const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const OUTPUT_DIR = path.join(__dirname, 'out');
const TEMPLATE_PATH = path.join(__dirname, 'informe_tecnico_template.tex');
const JSON_PATH = './resultados_analisis.json';

function prepareLogo(logoPath) {
  if (!logoPath) return null;
  try {
    if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    let src = path.isAbsolute(logoPath) ? logoPath : path.join(__dirname, logoPath);
    if (!fs.existsSync(src)) {
      const base = path.basename(logoPath, path.extname(logoPath));
      for (const e of ['.png', '.jpg', '.jpeg', '.pdf', '.svg']) {
        const candidate = path.join(__dirname, base + e);
        if (fs.existsSync(candidate)) { src = candidate; break; }
      }
      if (!fs.existsSync(src)) return null;
    }
    const destName = 'logo' + path.extname(src);
    fs.copyFileSync(src, path.join(OUTPUT_DIR, destName));
    return destName;
  } catch (e) { return null; }
}

const HARD_OPTIONS = {
  timeZone: 'Europe/Madrid',
  tech: 'Delphos Predictive',
  logoPath: 'C:\\Users\\delph\\proyectos_backend\\eficiencia_compresores\\logotexto.png',
  sala: '',
  compresorAnalizado: '',
  compresorObjetivo: '',
  verbose: true
};

// --- LaTeX helpers ---
function esc(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([#%&{}_$^~])/g, '\\$1');
}

function fmt(num, decimals = 3) {
  if (num === null || num === undefined || num === '-') return '-';
  const n = Number(num);
  return isFinite(n) ? n.toFixed(decimals) : '-';
}

function fmtEuro(v) {
  const n = Number(v);
  return isFinite(n) ? n.toLocaleString('es-ES', { minimumFractionDigits: 0, maximumFractionDigits: 0 }) + ' \\euro{}' : '-';
}

function fmtPct(v) {
  const n = Number(v);
  return isFinite(n) ? n.toFixed(1) + '\\%' : '-';
}

// --- Chart helpers ---
const MAX_SAMPLES = 300;

function sampleData(data, max) {
  if (data.length <= max) return data;
  const step = data.length / max;
  const result = [];
  for (let i = 0; i < max; i++) result.push(data[Math.floor(i * step)]);
  if (result[result.length - 1] !== data[data.length - 1]) result.push(data[data.length - 1]);
  return result;
}

function fmtTs(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${String(d.getUTCDate()).padStart(2,'0')}/${String(d.getUTCMonth()+1).padStart(2,'0')} ${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')}`;
}

function makeXticks(sampled, maxTicks = 10) {
  const interval = Math.max(1, Math.floor(sampled.length / maxTicks));
  const ticks = sampled.map((_, i) => i).filter(i => i % interval === 0);
  const labels = ticks.map(i => fmtTs(sampled[i].timestamp));
  return `\\pgfplotsset{xtick={${ticks.join(',')}}, xticklabels={${labels.join(',')}}}\n`;
}

function chartSEC(registros) {
  const valid = registros.filter(r => isFinite(Number(r.SEC_kWh_m3)));
  if (!valid.length) return '% Sin datos SEC';
  const s = sampleData(valid, MAX_SAMPLES);
  const cA = s.map((r, i) => `(${i}, ${Number(r.SEC_kWh_m3).toFixed(4)})`).join(' ');
  const cO = s.map((r, i) => isFinite(Number(r.SEC_objetivo)) ? `(${i}, ${Number(r.SEC_objetivo).toFixed(4)})` : null).filter(Boolean).join(' ');
  let t = makeXticks(s);
  t += `\\addplot[naranja, thick, mark=none, smooth] coordinates {${cA}};\n\\addlegendentry{SEC Analizado}\n`;
  if (cO) t += `\\addplot[azul, thick, mark=none, smooth] coordinates {${cO}};\n\\addlegendentry{SEC Objetivo}\n`;
  return t;
}

function chartStatesSection(registros, isVSD) {
  if (isVSD) {
    // VSD: power distribution histogram
    const onRegs = registros.filter(r => String(r.state||'').toUpperCase() === 'ON' && isFinite(Number(r.power_kw)));
    if (!onRegs.length) return '% Sin datos ON';
    const powers = onRegs.map(r => Number(r.power_kw));
    const maxP = Math.max(...powers);
    const bins = [0,0,0,0,0];
    const labels = ['0--20\\%','20--40\\%','40--60\\%','60--80\\%','80--100\\%'];
    for (const p of powers) {
      const pct = (p / maxP) * 100;
      bins[pct <= 20 ? 0 : pct <= 40 ? 1 : pct <= 60 ? 2 : pct <= 80 ? 3 : 4]++;
    }
    const total = onRegs.length;
    const pcts = bins.map(b => ((b / total) * 100).toFixed(1));
    const coords = pcts.map((p, i) => `(${i}, ${p})`).join(' ');

    return `\\begin{center}
\\begin{tikzpicture}
\\begin{axis}[
  width=0.85\\textwidth, height=6.5cm,
  xlabel={\\small Tramo de potencia (\\% de P\\textsubscript{máx} = ${maxP.toFixed(0)} kW)},
  ylabel={\\small Tiempo (\\%)},
  xticklabel style={font=\\scriptsize}, yticklabel style={font=\\scriptsize},
  ymin=0, grid=major, grid style={grisclaro},
  axis line style={gristexto}, tick style={gristexto},
  every axis label/.style={font=\\small, color=gristexto},
  nodes near coords, nodes near coords style={font=\\scriptsize, color=gristexto},
  bar width=1.2cm,
  xtick={0,1,2,3,4}, xticklabels={${labels.join(',')}},
]
\\addplot[ybar, fill=naranja, fill opacity=0.7, draw=naranja] coordinates {${coords}};
\\end{axis}
\\end{tikzpicture}
\\end{center}`;
  } else {
    const valid = registros.filter(r => r.state);
    if (!valid.length) return '% Sin datos de estado';
    const s = sampleData(valid, MAX_SAMPLES);
    const stateMap = { LOAD: 2, IDLE: 1, OFF: 0 };
    const coords = s.map((r, i) => `(${i}, ${stateMap[String(r.state).toUpperCase()] ?? 0})`).join(' ');
    let t = makeXticks(s);
    return `\\begin{center}
\\begin{tikzpicture}
\\begin{axis}[
  width=0.95\\textwidth, height=5cm,
  xlabel={\\small Registro}, ylabel={\\small Estado},
  xticklabel style={rotate=45, anchor=east, font=\\scriptsize},
  yticklabel style={font=\\scriptsize},
  ytick={0,1,2}, yticklabels={OFF, IDLE, LOAD},
  ymin=-0.3, ymax=2.3, grid=major, grid style={grisclaro},
  axis line style={gristexto}, tick style={gristexto},
  every axis label/.style={font=\\small, color=gristexto},
  line width=1.2pt,
]
${t}\\addplot[naranja, very thick, mark=none, const plot] coordinates {${coords}};
\\end{axis}
\\end{tikzpicture}
\\end{center}`;
  }
}

function chartPower(registros) {
  const valid = registros.filter(r => isFinite(Number(r.power_kw)));
  if (!valid.length) return '% Sin datos';
  const s = sampleData(valid, MAX_SAMPLES);
  const coords = s.map((r, i) => `(${i}, ${Number(r.power_kw).toFixed(2)})`).join(' ');
  let t = makeXticks(s);
  t += `\\addplot[azul, thick, mark=none, smooth, fill=azulclaro, fill opacity=0.2] coordinates {${coords}} \\closedcycle;\n`;
  t += `\\addlegendentry{Potencia (kW)}\n`;
  return t;
}

function chartCost(registros) {
  const valid = registros.filter(r => isFinite(Number(r.euro_m3)));
  if (!valid.length) return '% Sin datos';
  const s = sampleData(valid, MAX_SAMPLES);
  const cR = s.map((r, i) => `(${i}, ${Number(r.euro_m3).toFixed(4)})`).join(' ');
  const cO = s.map((r, i) => isFinite(Number(r.euro_m3_objetivo)) ? `(${i}, ${Number(r.euro_m3_objetivo).toFixed(4)})` : null).filter(Boolean).join(' ');
  let t = makeXticks(s);
  t += `\\addplot[naranja, thick, mark=none, smooth] coordinates {${cR}};\n\\addlegendentry{Coste Analizado}\n`;
  if (cO) t += `\\addplot[azul, thick, mark=none, smooth] coordinates {${cO}};\n\\addlegendentry{Coste Objetivo}\n`;
  return t;
}

// --- Detect VSD ---
function detectIsVSD(registros) {
  const states = new Set();
  registros.forEach(r => { if (r.state) states.add(String(r.state).toUpperCase()); });
  return (states.has('ON') || states.has('OFF')) && !states.has('LOAD') && !states.has('IDLE');
}

// --- Main generation ---
function generateTex(datos, opts = {}) {
  const template = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  const registros = Array.isArray(datos.data) ? datos.data : Array.isArray(datos.registros) ? datos.registros : [];
  const summary = datos.summary || {};
  const ids = summary.ids || {};
  const webConfig = datos.webConfig || {};
  const isVSD = detectIsVSD(registros);

  const date = new Date().toLocaleString('es-ES', { timeZone: opts.timeZone || 'UTC' });

  // IDs
  const flatIds = (arr) => {
    if (!Array.isArray(arr)) return [];
    return arr.reduce((acc, it) => acc.concat(Array.isArray(it) ? flatIds(it) : [it]), []);
  };
  const sala = opts.sala || (Array.isArray(ids.todos) ? flatIds(ids.todos).join(', ') : '');
  const compA = opts.compresorAnalizado || (ids.analizado ?? '');
  const compO = opts.compresorObjetivo || (ids.objetivo ?? '');
  const tipoA = isVSD ? 'VSD' : 'ONOFF';
  const tipoO = webConfig.objetivo?.tipo || (isVSD ? 'VSD' : 'ONOFF');

  const price = webConfig.energy?.price_kwh ?? '-';
  const fdp = webConfig.energy?.fdp ?? 0.85;

  // Summary rows
  const items = [];
  const add = (label, val, f) => {
    if (val == null) return;
    items.push(`\\color{gristexto}${esc(label)} & ${f ? f(val) : fmt(val)}`);
  };
  add('Coste real anual', summary.annualRealCost, fmtEuro);
  add('Coste teórico anual', summary.annualTheoCost, fmtEuro);
  add('Ahorro anual', summary.savings, fmtEuro);
  add('ROI', summary.roi);
  add('Payback (años)', summary.payback);
  if (isVSD) {
    add('Tiempo en ON', summary.percent_LOAD, fmtPct);
  } else {
    add('Tiempo en LOAD', summary.percent_LOAD, fmtPct);
    add('Tiempo en IDLE', summary.percent_IDLE, fmtPct);
  }
  add('Tiempo en OFF', summary.percent_OFF, fmtPct);
  add('Score promedio', summary.avg_score_load);
  add('Wear promedio', summary.avg_wear_load);
  const summaryRows = items.length ? items.map(r => r + ' \\\\[1pt]').join('\n') : '\\multicolumn{2}{l}{Sin datos.} \\\\';

  // Table rows (last 15)
  const tableRegs = registros.slice(-15);
  const tableRows = tableRegs.length ? tableRegs.map(r => {
    const ts = r.timestamp ? new Date(r.timestamp).toLocaleString('es-ES', { timeZone: opts.timeZone || 'UTC' }) : '';
    return `${esc(ts)} & ${fmt(r.power_kw)} & ${fmt(r.flow_m3_min)} & ${esc(r.state||'')} & ${fmt(r.SEC_kWh_m3)} & ${fmt(r.SEC_objetivo)} & ${fmt(r.score_load)} \\\\`;
  }).join('\n') : '\\multicolumn{7}{l}{Sin registros.} \\\\';

  // Wear section (depends on type)
  let wearSection = '';
  if (isVSD) {
    wearSection = `Para compresores VSD, el desgaste se calcula comparando la potencia actual con la potencia
que el compresor debería consumir según su curva original de fábrica, para el mismo caudal:

\\begin{equation}
  \\text{Wear}_i = \\min\\left(10,\\; 10 \\cdot \\frac{P_{\\text{original}}(Q_i)}{P_{\\text{actual},i}}\\right)
\\end{equation}

donde $P_{\\text{original}}(Q_i)$ se obtiene por interpolación lineal en la curva potencia-caudal original.`;
  } else {
    wearSection = `Para compresores Todo/Nada, el desgaste se calcula comparando la potencia actual en carga
con la potencia original de fábrica:

\\begin{equation}
  \\text{Wear}_i = \\min\\left(10,\\; 10 \\cdot \\frac{P_{\\text{original,load}}}{P_{\\text{actual},i}}\\right)
\\end{equation}

Solo se calcula cuando el compresor está en estado LOAD y se dispone de la potencia original del fabricante.`;
  }

  // ROI values
  let roiValues = '';
  if (summary.savings != null && summary.roi != null) {
    roiValues = `En el análisis actual, con un ahorro estimado de ${fmtEuro(summary.savings)} anuales:

\\begin{center}
\\small
\\begin{tabular}{l r}
\\toprule
\\textbf{Indicador} & \\textbf{Valor} \\\\
\\midrule
Ahorro anual & ${fmtEuro(summary.savings)} \\\\
ROI & ${fmt(summary.roi)} \\\\
Payback & ${fmt(summary.payback)} años \\\\
\\bottomrule
\\end{tabular}
\\end{center}`;
  } else {
    roiValues = 'No se ha podido calcular el ROI (falta el precio del compresor o no hay ahorro positivo).';
  }

  // --- Worked example: pick 3-4 registros in LOAD/ON with valid SEC ---
  const loadRegs = registros.filter(r => {
    const st = String(r.state || '').toUpperCase();
    return (st === 'LOAD' || st === 'ON') && isFinite(Number(r.SEC_kWh_m3)) && isFinite(Number(r.flow_m3_min));
  });
  // Pick first, middle, last of load registros (max 4)
  const pickIndices = loadRegs.length <= 4
    ? loadRegs.map((_, i) => i)
    : [0, Math.floor(loadRegs.length / 3), Math.floor(2 * loadRegs.length / 3), loadRegs.length - 1];
  const examples = pickIndices.map(i => loadRegs[i]).filter(Boolean);

  const priceNum = isFinite(Number(price)) ? Number(price) : 0.15;

  // Raw rows
  const exampleRawRows = examples.map(r => {
    const ts = r.timestamp ? new Date(r.timestamp).toLocaleString('es-ES', { timeZone: opts.timeZone || 'UTC' }) : '';
    return `${esc(ts)} & ${fmt(r.power_kw)} & ${fmt(r.flow_m3_min)} & ${esc(r.state || '')} \\\\`;
  }).join('\n');

  // Flow text
  const exampleFlowText = examples.map(r => {
    const P = Number(r.power_kw);
    const Q = Number(r.flow_m3_min);
    const ts = r.timestamp ? new Date(r.timestamp).toLocaleString('es-ES', { timeZone: opts.timeZone || 'UTC' }) : '?';
    return `\\textbf{${esc(ts)}}: Como el compresor está en carga con $P = ${P.toFixed(2)}$ kW, se le asigna $Q_i = ${Q.toFixed(3)}$ m³/min (reparto proporcional según ec.~\\ref{eq:reparto}).`;
  }).join('\n\n');

  // SEC text
  const exampleSecText = examples.map(r => {
    const P = Number(r.power_kw);
    const Q = Number(r.flow_m3_min);
    const sec = P / Q;
    const ts = r.timestamp ? new Date(r.timestamp).toLocaleString('es-ES', { timeZone: opts.timeZone || 'UTC' }) : '?';
    return `\\textbf{${esc(ts)}}: $\\text{SEC} = \\frac{${P.toFixed(2)}}{${Q.toFixed(3)}} = ${sec.toFixed(3)}$ kWh/m³`;
  }).join('\n\n');

  // Score text
  const exampleScoreText = examples.map(r => {
    const sec = Number(r.SEC_kWh_m3);
    const secO = Number(r.SEC_objetivo);
    const ts = r.timestamp ? new Date(r.timestamp).toLocaleString('es-ES', { timeZone: opts.timeZone || 'UTC' }) : '?';
    if (!isFinite(secO)) return `\\textbf{${esc(ts)}}: SEC objetivo no disponible.`;
    const score = Math.min(10, 10 * (secO / sec));
    return `\\textbf{${esc(ts)}}: $\\text{SEC}_{\\text{obj}} = ${secO.toFixed(3)}$ kWh/m³ $\\implies$ $\\text{Score} = \\min(10,\\; 10 \\times \\frac{${secO.toFixed(3)}}{${sec.toFixed(3)}}) = ${score.toFixed(2)}$`;
  }).join('\n\n');

  // Cost text
  const exampleCostText = examples.map(r => {
    const sec = Number(r.SEC_kWh_m3);
    const cost = sec * priceNum;
    const ts = r.timestamp ? new Date(r.timestamp).toLocaleString('es-ES', { timeZone: opts.timeZone || 'UTC' }) : '?';
    return `\\textbf{${esc(ts)}}: $${sec.toFixed(3)} \\times ${priceNum} = ${cost.toFixed(4)}$ \\euro{}/m³`;
  }).join('\n\n');

  // Result rows
  const exampleResultRows = examples.map(r => {
    const ts = r.timestamp ? new Date(r.timestamp).toLocaleString('es-ES', { timeZone: opts.timeZone || 'UTC' }) : '';
    return `${esc(ts)} & ${fmt(r.SEC_kWh_m3)} & ${fmt(r.SEC_objetivo)} & ${fmt(r.score_load)} & ${fmt(r.euro_m3, 4)} & ${fmt(r.euro_m3_objetivo, 4)} \\\\`;
  }).join('\n');

  // Charts
  const cSEC = chartSEC(registros);
  const cStates = chartStatesSection(registros, isVSD);
  const cPower = chartPower(registros);
  const cCost = chartCost(registros);
  const logoFile = opts.logoFile || '';

  // Replace
  return template
    .replace(/{{{DATE}}}/g, esc(date))
    .replace(/{{{TECH}}}/g, esc(opts.tech || '---'))
    .replace(/{{{LOGO_FILE}}}/g, esc(logoFile))
    .replace(/{{{SALA}}}/g, esc(sala))
    .replace(/{{{COMPRESOR_ANALIZADO}}}/g, esc(String(compA)))
    .replace(/{{{COMPRESOR_OBJETIVO}}}/g, esc(String(compO)))
    .replace(/{{{TIPO_ANALIZADO}}}/g, esc(tipoA))
    .replace(/{{{TIPO_OBJETIVO}}}/g, esc(tipoO))
    .replace(/{{{NUM_REGISTROS}}}/g, esc(String(registros.length)))
    .replace(/{{{PRECIO_KWH}}}/g, esc(String(price)))
    .replace(/{{{FDP}}}/g, esc(String(fdp)))
    .replace(/{{{SUMMARY_ROWS}}}/g, summaryRows)
    .replace(/{{{TABLE_ROWS}}}/g, tableRows)
    .replace(/{{{WEAR_SECTION}}}/g, wearSection)
    .replace(/{{{ROI_VALUES}}}/g, roiValues)
    .replace(/{{{EXAMPLE_RAW_ROWS}}}/g, exampleRawRows)
    .replace(/{{{EXAMPLE_FLOW_TEXT}}}/g, exampleFlowText)
    .replace(/{{{EXAMPLE_SEC_TEXT}}}/g, exampleSecText)
    .replace(/{{{EXAMPLE_SCORE_TEXT}}}/g, exampleScoreText)
    .replace(/{{{EXAMPLE_COST_TEXT}}}/g, exampleCostText)
    .replace(/{{{EXAMPLE_RESULT_ROWS}}}/g, exampleResultRows)
    .replace(/{{{CHART_SEC}}}/g, cSEC)
    .replace(/{{{CHART_STATES_SECTION}}}/g, cStates)
    .replace(/{{{CHART_POWER}}}/g, cPower)
    .replace(/{{{CHART_COST}}}/g, cCost);
}

function writeAndCompile(tex, outName) {
  if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const base = path.join(OUTPUT_DIR, outName);
  const texPath = base + '.tex';
  fs.writeFileSync(texPath, tex, 'utf8');

  return new Promise((resolve, reject) => {
    execFile('pdflatex', ['--version'], { timeout: 2000 }, (checkErr) => {
      if (checkErr) return resolve({ tex: texPath, message: 'pdflatex no disponible.' });
      const args = ['-interaction=nonstopmode', '-halt-on-error', texPath];
      const run = (cb) => execFile('pdflatex', args, { cwd: OUTPUT_DIR, timeout: 60000 }, cb);
      // 3 pasadas para TOC + lastpage
      run(() => run(() => run((err, stdout, stderr) => {
        const pdfPath = base + '.pdf';
        if (err && !fs.existsSync(pdfPath)) {
          return reject(new Error(`pdflatex falló:\n${stderr}\n${stdout}`));
        }
        try { ['aux','log','out','toc'].forEach(e => { const f = base+'.'+e; if(fs.existsSync(f)) fs.unlinkSync(f); }); } catch(e){}
        resolve({ pdf: pdfPath, log: stdout });
      })));
    });
  });
}

async function generarInformeTecnico(jsonPath, opciones = {}) {
  const datos = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const logoFile = prepareLogo(opciones.logoPath || HARD_OPTIONS.logoPath);
  const tex = generateTex(datos, { ...HARD_OPTIONS, ...opciones, logoFile });
  return writeAndCompile(tex, `tecnico_${Date.now()}`);
}

if (require.main === module) {
  generarInformeTecnico(JSON_PATH, HARD_OPTIONS)
    .then(res => {
      if (res.pdf) console.log('✅ PDF técnico:', res.pdf);
      else console.log('⚠️ TeX generado:', res.tex, res.message);
    })
    .catch(err => console.error('❌ Error:', err.message));
}

module.exports = { generarInformeTecnico, generateTex };
