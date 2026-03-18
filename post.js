const http = require('http');
const fs = require('fs');
const path = require('path');

// ===== CONFIGURACION =====
const IP_DESTINO = process.env.IP_DESTINO || '127.0.0.1';
const PUERTO = Number(process.env.PUERTO || 3000);
const RUTA = process.env.RUTA || '/subir';
const DIRECTORIO_OUT = path.join(__dirname, 'out');
const JSON_FILE = path.join(__dirname, 'resultados_analisis.json');
// =========================

function latestPdfFile() {
  if (!fs.existsSync(DIRECTORIO_OUT)) return null;
  const files = fs
    .readdirSync(DIRECTORIO_OUT)
    .filter((f) => f.toLowerCase().endsWith('.pdf'))
    .map((f) => ({
      fileName: f,
      fullPath: path.join(DIRECTORIO_OUT, f),
      mtimeMs: fs.statSync(path.join(DIRECTORIO_OUT, f)).mtimeMs
    }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  return files.length ? files[0] : null;
}

function toBase64(p) {
  return fs.readFileSync(p).toString('base64');
}

function createPayload() {
  const latest = latestPdfFile();
  if (!latest) {
    throw new Error('No se encontro ningun PDF en ./out. Genera un informe antes de enviar.');
  }
  if (!fs.existsSync(JSON_FILE)) {
    throw new Error('No se encontro resultados_analisis.json en la raiz del proyecto.');
  }

  const files = [
    {
      field: 'informe',
      fileName: latest.fileName,
      contentBase64: toBase64(latest.fullPath)
    },
    {
      field: 'resultado_analisis',
      fileName: path.basename(JSON_FILE),
      contentBase64: toBase64(JSON_FILE)
    }
  ];

  return JSON.stringify({ files });
}

function send() {
  let payload;
  try {
    payload = createPayload();
  } catch (err) {
    console.error('Error preparando archivos:', err.message);
    process.exitCode = 1;
    return;
  }

  const options = {
    hostname: IP_DESTINO,
    port: PUERTO,
    path: RUTA,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload)
    }
  };

  console.log(`Enviando a http://${IP_DESTINO}:${PUERTO}${RUTA}`);

  const req = http.request(options, (res) => {
    let respuesta = '';
    res.on('data', (chunk) => {
      respuesta += chunk;
    });
    res.on('end', () => {
      console.log(`Codigo de respuesta: ${res.statusCode}`);
      console.log('Respuesta del servidor:');
      console.log(respuesta);
    });
  });

  req.on('error', (err) => {
    console.error('Error en la peticion:', err.message);
  });

  req.write(payload);
  req.end();
}

send();