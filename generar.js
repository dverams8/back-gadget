const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

// Configuración
const OUTPUT_DIR = path.join(__dirname, 'out');
const TEMPLATE_PATH = path.join(__dirname, 'informe_template.tex');
const JSON_PATH = './resultados_analisis.json';

function prepareLogo(logoPath) {
  if (!logoPath) return null;
  try {
    if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    let src = path.isAbsolute(logoPath) ? logoPath : path.join(__dirname, logoPath);
    if (!fs.existsSync(src)) {
      const base = path.basename(logoPath, path.extname(logoPath));
      const tryExts = ['.png', '.jpg', '.jpeg', '.pdf', '.svg'];
      let found = null;
      for (const e of tryExts) {
        const candidate = path.join(__dirname, base + e);
        if (fs.existsSync(candidate)) { found = candidate; break; }
      }
      if (found) src = found; else return null;
    }
    const destName = 'logo' + path.extname(src);
    const dest = path.join(OUTPUT_DIR, destName);
    fs.copyFileSync(src, dest);
    return destName;
  } catch (e) {
    if (HARD_OPTIONS.verbose) console.warn('[INFO] prepareLogo falló:', e.message);
    return null;
  }
}

const HARD_OPTIONS = {
  timeZone: 'Europe/Madrid',
  tech: 'Delphos Predictive',
  legalText: 'Documento generado automáticamente a partir de datos de análisis.',
  legalText2: 'Delphos Predictive es una marca registrada de Mecainca S.L.',
  logoPath: 'C:\\Users\\delph\\proyectos_backend\\eficiencia_compresores\\logotexto.png',
  sala: '',
  compresorAnalizado: '',
  compresorObjetivo: '',
  empresaNombre: 'Delphos Predictive — Mecainca S.L.',
  empresaDireccion: 'Polígono Industrial Güímar, España',
  empresaContacto: 'info@delphospredictive.es | +34 611 937 056',
  empresaHorario: 'L-V 8:00 - 16:00',
  verbose: true
};

// --- Funciones auxiliares ---
function escapeLatex(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([#%&{}_$^~\\\\])/g, '\\$1');
}

function formatNumber(num) {
  if (num === null || num === undefined || num === '-') return '-';
  const n = Number(num);
  return isFinite(n) ? n.toFixed(3) : '-';
}

function renderTableRows(registros, timeZone) {
  if (!registros || registros.length === 0) {
    return '\\multicolumn{6}{l}{No hay registros.} \\\\';
  }
  const trials = registros.slice(-20);
  const lines = trials.map(r => {
    const ts = r.timestamp ? new Date(r.timestamp).toLocaleString('es-ES', { timeZone }) : '';
    return `${escapeLatex(ts)} & ${formatNumber(r.power_kw)} & ${formatNumber(r.flow_m3_min)} & ${escapeLatex(r.state || '')} & ${formatNumber(r.SEC_kWh_m3)} & ${formatNumber(r.euro_m3)} \\\\`;
  });
  return lines.join('\n');
}

// --- VSD detection ---
// Un compresor es VSD si sus estados son solo ON/OFF (no tiene IDLE/LOAD)
function detectIsVSD(registros) {
  const states = new Set();
  registros.forEach(r => {
    if (r.state) states.add(String(r.state).toUpperCase());
  });
  // VSD: tiene ON y/o OFF, pero NO tiene LOAD ni IDLE
  const hasLoadIdle = states.has('LOAD') || states.has('IDLE');
  const hasOnOff = states.has('ON') || states.has('OFF');
  return hasOnOff && !hasLoadIdle;
}

// --- Chart helpers ---
const MAX_CHART_SAMPLES = 300; // Alta resolución

function sampleData(data, maxSamples) {
  if (data.length <= maxSamples) return data;
  const step = data.length / maxSamples;
  const result = [];
  for (let i = 0; i < maxSamples; i++) {
    result.push(data[Math.floor(i * step)]);
  }
  // Siempre incluir el último
  if (result[result.length - 1] !== data[data.length - 1]) {
    result.push(data[data.length - 1]);
  }
  return result;
}

function formatTimestampLabel(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}/${mo} ${hh}:${mm}`;
}

function makeXticks(sampled, maxTicks = 10) {
  const tickInterval = Math.max(1, Math.floor(sampled.length / maxTicks));
  const xticks = sampled.map((_, i) => i).filter(i => i % tickInterval === 0);
  const xticklabels = xticks.map(i => formatTimestampLabel(sampled[i].timestamp));
  return `\\pgfplotsset{xtick={${xticks.join(',')}}, xticklabels={${xticklabels.join(',')}}}\n`;
}

// --- Chart generators ---
function generateChartSEC(registros) {
  const valid = registros.filter(r => isFinite(Number(r.SEC_kWh_m3)));
  if (valid.length === 0) return '% Sin datos SEC';

  const sampled = sampleData(valid, MAX_CHART_SAMPLES);

  const coordsA = sampled.map((r, i) => `(${i}, ${Number(r.SEC_kWh_m3).toFixed(4)})`).join(' ');
  const coordsO = sampled
    .map((r, i) => isFinite(Number(r.SEC_objetivo)) ? `(${i}, ${Number(r.SEC_objetivo).toFixed(4)})` : null)
    .filter(Boolean).join(' ');

  let tex = makeXticks(sampled);
  tex += `\\addplot[naranja, thick, mark=none, smooth] coordinates {${coordsA}};\n`;
  tex += `\\addlegendentry{SEC Analizado}\n`;
  if (coordsO.length > 0) {
    tex += `\\addplot[azul, thick, mark=none, smooth] coordinates {${coordsO}};\n`;
    tex += `\\addlegendentry{SEC Objetivo}\n`;
  }
  return tex;
}

function generateChartStatesFixedSpeed(registros) {
  // Para compresores de velocidad fija: LOAD/IDLE/OFF como const plot
  const valid = registros.filter(r => r.state);
  if (valid.length === 0) return '% Sin datos de estado';

  const sampled = sampleData(valid, MAX_CHART_SAMPLES);
  const stateMap = { LOAD: 2, IDLE: 1, OFF: 0 };
  const coords = sampled.map((r, i) => {
    const v = stateMap[String(r.state).toUpperCase()] ?? 0;
    return `(${i}, ${v})`;
  }).join(' ');

  let tex = makeXticks(sampled);
  tex += `\\addplot[naranja, very thick, mark=none, const plot] coordinates {${coords}};\n`;
  return tex;
}

function generateChartStatesVSD(registros) {
  // Para VSD: ON/OFF como const plot (1 = ON, 0 = OFF)
  const valid = registros.filter(r => r.state);
  if (valid.length === 0) return '% Sin datos de estado';

  const sampled = sampleData(valid, MAX_CHART_SAMPLES);
  const coords = sampled.map((r, i) => {
    const v = String(r.state).toUpperCase() === 'ON' ? 1 : 0;
    return `(${i}, ${v})`;
  }).join(' ');

  let tex = makeXticks(sampled);
  tex += `\\addplot[naranja, very thick, mark=none, const plot] coordinates {${coords}};\n`;
  return tex;
}

function generateChartPower(registros) {
  const valid = registros.filter(r => isFinite(Number(r.power_kw)));
  if (valid.length === 0) return '% Sin datos de potencia';

  const sampled = sampleData(valid, MAX_CHART_SAMPLES);
  const coords = sampled.map((r, i) => `(${i}, ${Number(r.power_kw).toFixed(2)})`).join(' ');

  let tex = makeXticks(sampled);
  tex += `\\addplot[azul, thick, mark=none, smooth, fill=azulclaro, fill opacity=0.2] coordinates {${coords}} \\closedcycle;\n`;
  tex += `\\addlegendentry{Potencia (kW)}\n`;
  return tex;
}

function generateChartCost(registros) {
  const valid = registros.filter(r => isFinite(Number(r.euro_m3)));
  if (valid.length === 0) return '% Sin datos de coste';

  const sampled = sampleData(valid, MAX_CHART_SAMPLES);
  const coordsR = sampled.map((r, i) => `(${i}, ${Number(r.euro_m3).toFixed(4)})`).join(' ');
  const coordsO = sampled
    .map((r, i) => isFinite(Number(r.euro_m3_objetivo)) ? `(${i}, ${Number(r.euro_m3_objetivo).toFixed(4)})` : null)
    .filter(Boolean).join(' ');

  let tex = makeXticks(sampled);
  tex += `\\addplot[naranja, thick, mark=none, smooth] coordinates {${coordsR}};\n`;
  tex += `\\addlegendentry{Coste Analizado}\n`;
  if (coordsO.length > 0) {
    tex += `\\addplot[azul, thick, mark=none, smooth] coordinates {${coordsO}};\n`;
    tex += `\\addlegendentry{Coste Objetivo}\n`;
  }
  return tex;
}

// --- VSD: histograma de potencia en tramos de 20% ---
function generateVSDPowerDistribution(registros) {
  // Solo registros ON con potencia válida
  const onRegs = registros.filter(r =>
    String(r.state || '').toUpperCase() === 'ON' && isFinite(Number(r.power_kw))
  );
  if (onRegs.length === 0) return { chartTex: '% Sin datos ON', tableRows: '' };

  const powers = onRegs.map(r => Number(r.power_kw));
  const maxPower = Math.max(...powers);

  // 5 tramos de 20%: 0-20%, 20-40%, 40-60%, 60-80%, 80-100%
  const bins = [0, 0, 0, 0, 0];
  const binLabels = ['0--20\\%', '20--40\\%', '40--60\\%', '60--80\\%', '80--100\\%'];

  for (const p of powers) {
    const pct = (p / maxPower) * 100;
    if (pct <= 20) bins[0]++;
    else if (pct <= 40) bins[1]++;
    else if (pct <= 60) bins[2]++;
    else if (pct <= 80) bins[3]++;
    else bins[4]++;
  }

  const total = onRegs.length;
  const pcts = bins.map(b => ((b / total) * 100).toFixed(1));

  // Gráfico de barras pgfplots
  const coords = pcts.map((p, i) => `(${i}, ${p})`).join(' ');
  const chartTex = `\\pgfplotsset{xtick={0,1,2,3,4}, xticklabels={${binLabels.join(',')}}}\n`
    + `\\addplot[ybar, bar width=1.2cm, fill=naranja, fill opacity=0.7, draw=naranja] coordinates {${coords}};\n`;

  // Tabla
  const tableRows = binLabels.map((label, i) =>
    `\\color{gristexto}${label} de P\\textsubscript{máx} (${maxPower.toFixed(0)} kW) & ${pcts[i]}\\%`
  ).map(row => row + ' \\\\[2pt]').join('\n');

  return { chartTex, tableRows, maxPower: maxPower.toFixed(1) };
}

// --- Generación de secciones condicionales ---
function buildStatesSection(registros, isVSD) {
  if (isVSD) {
    // Para VSD: histograma de distribución de potencia en tramos de 20%
    const { chartTex, tableRows, maxPower } = generateVSDPowerDistribution(registros);
    if (!chartTex || chartTex.includes('Sin datos')) {
      return `{\\normalsize \\bfseries \\color{gristexto}2. Distribución de Potencia en Funcionamiento (VSD)}
\\vspace{4pt}

{\\small \\color{gristexto}No hay datos suficientes para generar la distribución de potencia.}`;
    }

    return `{\\normalsize \\bfseries \\color{gristexto}2. Distribución de Potencia en Funcionamiento (VSD)}
\\vspace{4pt}

{\\small \\color{gristexto}
Al tratarse de un compresor de velocidad variable (VSD), los estados operativos se limitan a
ON y OFF. La modulación de carga se refleja en la variación de potencia consumida.
El siguiente histograma muestra el porcentaje de tiempo que el compresor opera en cada tramo
de potencia respecto a su potencia máxima registrada (${maxPower} kW), dividido en intervalos del 20\\%.
}
\\vspace{6pt}

\\begin{center}
\\begin{tikzpicture}
\\begin{axis}[
  width=0.85\\textwidth,
  height=6.5cm,
  xlabel={\\small Tramo de potencia},
  ylabel={\\small Tiempo (\\%)},
  xticklabel style={font=\\scriptsize},
  yticklabel style={font=\\scriptsize},
  ymin=0,
  grid=major,
  grid style={grisclaro},
  axis line style={gristexto},
  tick style={gristexto},
  every axis label/.style={font=\\small, color=gristexto},
  nodes near coords,
  nodes near coords style={font=\\scriptsize, color=gristexto},
  bar width=1.2cm,
]
${chartTex}
\\end{axis}
\\end{tikzpicture}
\\end{center}

\\vspace{6pt}

\\begin{center}
\\small
\\begin{tabular}{l r}
\\toprule
\\textbf{\\color{gristexto}Tramo de potencia} & \\textbf{\\color{gristexto}Tiempo} \\\\
\\midrule
${tableRows}
\\bottomrule
\\end{tabular}
\\end{center}`;
  } else {
    const chartCode = generateChartStatesFixedSpeed(registros);
    return `{\\normalsize \\bfseries \\color{gristexto}2. Estados Operativos del Compresor}
\\vspace{4pt}

{\\small \\color{gristexto}
Evolución temporal del estado operativo: \\textbf{2} = LOAD (plena carga),
\\textbf{1} = IDLE (marcha en vacío), \\textbf{0} = OFF (apagado).
Un exceso de tiempo en IDLE indica ineficiencia operativa.
}
\\vspace{6pt}

\\begin{center}
\\begin{tikzpicture}
\\begin{axis}[
  width=0.95\\textwidth,
  height=5cm,
  xlabel={\\small Timestamp},
  ylabel={\\small Estado},
  xticklabel style={rotate=45, anchor=east, font=\\scriptsize},
  yticklabel style={font=\\scriptsize},
  ytick={0,1,2},
  yticklabels={OFF, IDLE, LOAD},
  ymin=-0.3, ymax=2.3,
  grid=major,
  grid style={grisclaro},
  axis line style={gristexto},
  tick style={gristexto},
  every axis label/.style={font=\\small, color=gristexto},
  line width=1.2pt,
]
${chartCode}
\\end{axis}
\\end{tikzpicture}
\\end{center}`;
  }
}

// --- Generación principal ---
function generateTex(datos, opts = {}) {
  const template = fs.readFileSync(TEMPLATE_PATH, 'utf8');

  const registros = Array.isArray(datos.registros) ? datos.registros : Array.isArray(datos.data) ? datos.data : [];
  const summary = datos.summary || {};
  const ids = summary.ids || {};

  const isVSD = detectIsVSD(registros);
  if (HARD_OPTIONS.verbose) console.log(`[INFO] Tipo de compresor detectado: ${isVSD ? 'VSD' : 'Velocidad fija'}`);

  const date = new Date().toLocaleString('es-ES', { timeZone: opts.timeZone || 'UTC' });

  // --- Summary rows ---
  let summaryRows = '';
  if (Object.keys(summary).length > 0) {
    const items = [];
    const addItem = (label, value, fmt) => {
      if (value === null || value === undefined) return;
      const fmtVal = fmt ? fmt(value) : formatNumber(value);
      items.push(`\\color{gristexto}${escapeLatex(label)} & ${fmtVal}`);
    };

    const fmtEuro = v => { const n = Number(v); return isFinite(n) ? n.toLocaleString('es-ES', {minimumFractionDigits: 0, maximumFractionDigits: 0}) + ' \\euro{}' : '-'; };
    const fmtPct = v => { const n = Number(v); return isFinite(n) ? n.toFixed(1) + '\\%' : '-'; };

    addItem('Costo real anual', summary.annualRealCost, fmtEuro);
    addItem('Costo teórico anual', summary.annualTheoCost, fmtEuro);
    addItem('Ahorro anual', summary.savings, fmtEuro);
    addItem('ROI', summary.roi);
    addItem('Payback (años)', summary.payback);

    if (isVSD) {
      addItem('Tiempo en ON', summary.percent_LOAD != null ? summary.percent_LOAD : summary.percent_ON, fmtPct);
      addItem('Tiempo en OFF', summary.percent_OFF, fmtPct);
    } else {
      addItem('Tiempo en LOAD', summary.percent_LOAD, fmtPct);
      addItem('Tiempo en IDLE', summary.percent_IDLE, fmtPct);
      addItem('Tiempo en OFF', summary.percent_OFF, fmtPct);
    }

    addItem('Score promedio', summary.avg_score_load);
    addItem('Wear promedio', summary.avg_wear_load);

    summaryRows = items.length > 0
      ? items.map(row => row + ' \\\\[1pt]').join('\n')
      : '\\multicolumn{2}{l}{No hay datos de resumen.} \\\\';
  } else {
    summaryRows = '\\multicolumn{2}{l}{No hay datos de resumen.} \\\\';
  }

  // --- States summary rows ---
  let statesSummaryRows = '';
  let statesDescription = '';
  if (isVSD) {
    const stItems = [];
    const pctOn = summary.percent_LOAD ?? summary.percent_ON;
    if (pctOn != null) stItems.push(`\\color{verde}ON & ${Number(pctOn).toFixed(1)}\\%`);
    if (summary.percent_OFF != null) stItems.push(`\\color{rojo}OFF & ${Number(summary.percent_OFF).toFixed(1)}\\%`);
    statesSummaryRows = stItems.length > 0
      ? stItems.map(row => row + ' \\\\[2pt]').join('\n')
      : '\\multicolumn{2}{l}{Sin datos.} \\\\';
    statesDescription = 'Distribución del tiempo entre estados ON (en funcionamiento) y OFF (apagado) del compresor VSD.';
  } else {
    const stItems = [];
    if (summary.percent_LOAD != null) stItems.push(`\\color{verde}LOAD & ${Number(summary.percent_LOAD).toFixed(1)}\\%`);
    if (summary.percent_IDLE != null) stItems.push(`\\color{amarillo}IDLE & ${Number(summary.percent_IDLE).toFixed(1)}\\%`);
    if (summary.percent_OFF != null) stItems.push(`\\color{rojo}OFF & ${Number(summary.percent_OFF).toFixed(1)}\\%`);
    statesSummaryRows = stItems.length > 0
      ? stItems.map(row => row + ' \\\\[2pt]').join('\n')
      : '\\multicolumn{2}{l}{Sin datos.} \\\\';
    statesDescription = 'Reparto porcentual del tiempo entre los estados operativos del compresor.';
  }

  const tableRows = renderTableRows(registros, opts.timeZone);

  // --- Charts ---
  const chartSEC = generateChartSEC(registros);
  const chartStatesSection = buildStatesSection(registros, isVSD);
  const chartPower = generateChartPower(registros);
  const chartCost = generateChartCost(registros);

  // --- IDs ---
  const logoFile = opts.logoFile || '';
  const flattenIds = (arr) => {
    if (!Array.isArray(arr)) return [];
    return arr.reduce((acc, item) => acc.concat(Array.isArray(item) ? flattenIds(item) : [item]), []);
  };
  const salaIds = Array.isArray(ids.todos) ? flattenIds(ids.todos).join(', ') : '';
  const sala = opts.sala || salaIds;
  const compresorAnalizado = opts.compresorAnalizado || (ids.analizado ?? '');
  const compresorObjetivo = opts.compresorObjetivo || (ids.objetivo ?? '');

  // --- Diagnóstico ---
  const avgScore = summary.avg_score_load;
  const avgWear = summary.avg_wear_load;

  const mejoriaReemplazo = (avgScore !== null && avgScore !== undefined && Number(avgScore) < 10)
    ? '\\textcolor{verde}{Sí}'
    : '\\textcolor{rojo}{No}';

  const desgasteCompresor = (avgWear !== null && avgWear !== undefined && Number(avgWear) < 10)
    ? '\\textcolor{verde}{Sí}'
    : '\\textcolor{rojo}{No}';

  // --- SEC máximo ---
  let secMaxAnalizado = '-';
  let secMaxObjetivo = '-';

  if (registros.length > 0) {
    const valsA = registros.map(r => Number(r.SEC_kWh_m3)).filter(v => isFinite(v));
    if (valsA.length > 0) secMaxAnalizado = Math.max(...valsA).toFixed(3);
    const valsO = registros.map(r => Number(r.SEC_objetivo)).filter(v => isFinite(v));
    if (valsO.length > 0) secMaxObjetivo = Math.max(...valsO).toFixed(3);
  }
  if (secMaxAnalizado === '-' && summary.sec_max_analizado != null) secMaxAnalizado = Number(summary.sec_max_analizado).toFixed(3);
  if (secMaxObjetivo === '-' && summary.sec_max_objetivo != null) secMaxObjetivo = Number(summary.sec_max_objetivo).toFixed(3);

  // --- Datos de empresa ---
  const empresaNombre = opts.empresaNombre || '';
  const empresaDireccion = opts.empresaDireccion || '';
  const empresaContacto = opts.empresaContacto || '';
  const empresaHorario = opts.empresaHorario || '';

  // --- Observaciones auto-generadas ---
  const scoreNum = (avgScore !== null && avgScore !== undefined) ? Number(avgScore) : null;
  const wearNum = (avgWear !== null && avgWear !== undefined) ? Number(avgWear) : null;
  const mejoraPct = scoreNum !== null ? ((10 - scoreNum) * 10).toFixed(1) : null;
  const desgastePct = wearNum !== null ? ((10 - wearNum) * 10).toFixed(1) : null;

  const fmtCurrency = (v) => {
    const n = Number(v);
    if (!isFinite(n)) return '-';
    return n.toLocaleString('es-ES', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  };

  let parrafo1 = '';
  if (scoreNum !== null && scoreNum < 10) {
    parrafo1 = `Tras el análisis comparativo, se ha identificado una oportunidad de mejora energética del ${mejoraPct}\\% `
      + `al sustituir el compresor ${escapeLatex(String(compresorAnalizado))} por el modelo ${escapeLatex(String(compresorObjetivo))}. `
      + `Esta mejora se traduce en un ahorro estimado de ${fmtCurrency(summary.savings)} \\euro{} anuales, `
      + `con un periodo de retorno de la inversión de ${formatNumber(summary.payback)} años `
      + `y un ROI de ${formatNumber(summary.roi)}.`;
  } else {
    parrafo1 = `Tras el análisis comparativo, no se ha detectado una mejora significativa de eficiencia `
      + `al sustituir el compresor ${escapeLatex(String(compresorAnalizado))} por el modelo ${escapeLatex(String(compresorObjetivo))}. `
      + `Los datos indican que el compresor actual opera dentro de los parámetros esperados `
      + `y el reemplazo no generaría un ahorro económico relevante en las condiciones actuales.`;
  }

  let parrafo2 = '';
  if (wearNum !== null && wearNum < 10 && parseFloat(desgastePct) > 0.5) {
    parrafo2 = `Se ha detectado un desgaste del ${desgastePct}\\% respecto a los datos teóricos del compresor analizado. `
      + `Esto indica una pérdida progresiva de rendimiento que conviene monitorizar y que podría justificar `
      + `una intervención de mantenimiento o la planificación de su sustitución.`;
  } else {
    parrafo2 = `No se ha detectado un desgaste significativo en el compresor analizado. `
      + `El equipo opera en línea con sus especificaciones teóricas, lo que indica un buen estado de conservación.`;
  }

  const observaciones = parrafo1 + '\n\n\\vspace{4pt}\n\n' + parrafo2;

  // --- Sustitución ---
  const filled = template
    .replace(/{{{DATE}}}/g, escapeLatex(date))
    .replace(/{{{TECH}}}/g, escapeLatex(opts.tech || '---'))
    .replace(/{{{LOGO_FILE}}}/g, escapeLatex(logoFile))
    .replace(/{{{SALA}}}/g, escapeLatex(sala))
    .replace(/{{{COMPRESOR_ANALIZADO}}}/g, escapeLatex(compresorAnalizado))
    .replace(/{{{COMPRESOR_OBJETIVO}}}/g, escapeLatex(compresorObjetivo))
    .replace(/{{{SUMMARY_ROWS}}}/g, summaryRows)
    .replace(/{{{TABLE_ROWS}}}/g, tableRows)
    .replace(/{{{STATES_SUMMARY_ROWS}}}/g, statesSummaryRows)
    .replace(/{{{STATES_DESCRIPTION}}}/g, statesDescription)
    .replace(/{{{MEJORIA_REEMPLAZO}}}/g, mejoriaReemplazo)
    .replace(/{{{DESGASTE_COMPRESOR}}}/g, desgasteCompresor)
    .replace(/{{{SEC_MAX_ANALIZADO}}}/g, escapeLatex(secMaxAnalizado))
    .replace(/{{{SEC_MAX_OBJETIVO}}}/g, escapeLatex(secMaxObjetivo))
    .replace(/{{{OBSERVACIONES}}}/g, observaciones)
    .replace(/{{{CHART_SEC}}}/g, chartSEC)
    .replace(/{{{CHART_STATES_SECTION}}}/g, chartStatesSection)
    .replace(/{{{CHART_POWER}}}/g, chartPower)
    .replace(/{{{CHART_COST}}}/g, chartCost)
    .replace(/{{{EMPRESA_NOMBRE}}}/g, escapeLatex(empresaNombre))
    .replace(/{{{EMPRESA_DIRECCION}}}/g, escapeLatex(empresaDireccion))
    .replace(/{{{EMPRESA_CONTACTO}}}/g, escapeLatex(empresaContacto))
    .replace(/{{{EMPRESA_HORARIO}}}/g, escapeLatex(empresaHorario));
  return filled;
}

function writeAndCompile(tex, outName) {
  if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const base = path.join(OUTPUT_DIR, outName);
  const texPath = base + '.tex';
  fs.writeFileSync(texPath, tex, 'utf8');

  return new Promise((resolve, reject) => {
    execFile('pdflatex', ['--version'], { timeout: 2000 }, (checkErr) => {
      if (checkErr) {
        return resolve({ tex: texPath, message: 'pdflatex no encontrado. Instala LaTeX o usa otra herramienta.' });
      }

      const args = ['-interaction=nonstopmode', '-halt-on-error', texPath];
      const runLatex = (cb) => execFile('pdflatex', args, { cwd: OUTPUT_DIR, timeout: 60000 }, cb);

      // Dos pasadas para lastpage
      runLatex((err1, stdout1, stderr1) => {
        runLatex((err, stdout, stderr) => {
          const pdfPath = base + '.pdf';
          const pdfExiste = fs.existsSync(pdfPath);

          if (err && !pdfExiste) {
            const error = new Error(`pdflatex falló:\n${stderr || '(sin stderr)'}\n${stdout}`);
            error.stderr = stderr;
            error.stdout = stdout;
            return reject(error);
          }

          if (err && pdfExiste && HARD_OPTIONS.verbose) {
            console.log('⚠️ pdflatex terminó con advertencia, pero el PDF se generó.');
          }

          try {
            ['aux', 'log', 'out'].forEach(ext => {
              const f = path.join(OUTPUT_DIR, outName + '.' + ext);
              if (fs.existsSync(f)) fs.unlinkSync(f);
            });
          } catch (e) {}

          resolve({ pdf: pdfPath, log: stdout });
        });
      });
    });
  });
}

async function generarInformeDesdeJSON(jsonPath, opciones = {}) {
  const raw = fs.readFileSync(jsonPath, 'utf8');
  const datos = JSON.parse(raw);

  const logoFile = prepareLogo(opciones.logoPath || HARD_OPTIONS.logoPath);
  const tex = generateTex(datos, {
    ...HARD_OPTIONS,
    ...opciones,
    logoFile: logoFile
  });
  const outName = `informe_${Date.now()}`;
  const resultado = await writeAndCompile(tex, outName);
  return resultado;
}

if (require.main === module) {
  generarInformeDesdeJSON(JSON_PATH, HARD_OPTIONS)
    .then(res => {
      if (res.pdf) console.log('✅ PDF generado:', res.pdf);
      else if (res.tex) console.log('⚠️ TeX generado (pdflatex no disponible):', res.tex, '\n', res.message);
    })
    .catch(err => console.error('❌ Error:', err.message));
}