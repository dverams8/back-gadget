const express = require('express');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { runPipeline } = require('./compressorToolMysql');

const app = express();

const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 3000);
const UPLOAD_DIR = path.join(__dirname, 'uploads');

if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

const LAST_UPLOAD_PATH = path.join(UPLOAD_DIR, 'last-upload.json');

app.use(express.json({ limit: '200mb' }));

// Permite que un frontend en otro origen (IP:puerto distinto) consuma la API.
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Exponer archivos subidos para visualizacion/descarga desde el frontend.
app.use('/uploads', express.static(UPLOAD_DIR));

function localIps() {
  const nets = os.networkInterfaces();
  const out = [];
  for (const ifaceName of Object.keys(nets)) {
    for (const net of nets[ifaceName] || []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address);
    }
  }
  return out;
}

app.get('/health', (_req, res) => {
  res.json({ ok: true, host: HOST, port: PORT, ips: localIps() });
});

app.get('/resultados', (_req, res) => {
  // Prioriza el JSON subido mas reciente; si no existe, usa el archivo local del proyecto.
  const uploaded = path.join(UPLOAD_DIR, 'resultados_analisis.json');
  const local = path.join(__dirname, 'resultados_analisis.json');
  const p = fs.existsSync(uploaded) ? uploaded : local;
  if (!fs.existsSync(p)) {
    return res.status(404).json({ ok: false, error: 'No existe resultados_analisis.json en el servidor.' });
  }

  try {
    const raw = fs.readFileSync(p, 'utf8');
    const json = JSON.parse(raw);
    return res.json(json);
  } catch (err) {
    return res.status(500).json({ ok: false, error: `No se pudo leer resultados_analisis.json: ${err.message}` });
  }
});

app.get('/api/latest', (req, res) => {
  if (!fs.existsSync(LAST_UPLOAD_PATH)) {
    return res.status(404).json({ ok: false, error: 'Aun no se recibieron archivos en /subir.' });
  }

  try {
    const lastUpload = JSON.parse(fs.readFileSync(LAST_UPLOAD_PATH, 'utf8'));
    const host = req.headers.host;
    const origin = `${req.protocol}://${host}`;

    const withUrls = {
      ...lastUpload,
      pdfUrl: lastUpload.pdfFile ? `${origin}/uploads/${encodeURIComponent(lastUpload.pdfFile)}` : null,
      jsonUrl: lastUpload.jsonFile ? `${origin}/uploads/${encodeURIComponent(lastUpload.jsonFile)}` : `${origin}/resultados`
    };
    return res.json({ ok: true, latest: withUrls });
  } catch (err) {
    return res.status(500).json({ ok: false, error: `No se pudo leer metadata de ultima carga: ${err.message}` });
  }
});

function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function validateCalculoPayload(body) {
  const errors = [];
  const ids = body?.ids || {};

  if (!Array.isArray(ids.medidorIds) || ids.medidorIds.length === 0) {
    errors.push('ids.medidorIds debe ser un array con al menos un id.');
  }
  if (!Number.isInteger(ids.compresorId)) {
    errors.push('ids.compresorId es obligatorio y debe ser entero.');
  }
  if (!Number.isInteger(ids.perifericoId)) {
    errors.push('ids.perifericoId es obligatorio y debe ser entero.');
  }
  if (!Number.isInteger(ids.linkEntradaId)) {
    errors.push('ids.linkEntradaId es obligatorio y debe ser entero.');
  }

  if (!isNumber(body?.energy?.price_kwh)) {
    errors.push('energy.price_kwh es obligatorio y debe ser numérico.');
  }
  if (!body?.analizado?.tipo || !body?.objetivo?.tipo) {
    errors.push('analizado.tipo y objetivo.tipo son obligatorios.');
  }

  return errors;
}

app.post('/calcular', async (req, res) => {
  const body = req.body || {};
  const validationErrors = validateCalculoPayload(body);

  if (validationErrors.length > 0) {
    return res.status(400).json({
      ok: false,
      error: 'Payload inválido para cálculo.',
      details: validationErrors
    });
  }

  const ids = body.ids;

  try {
    const result = await runPipeline(
      ids.medidorIds,
      ids.compresorId,
      ids.perifericoId,
      ids.linkEntradaId,
      body
    );

    if (!result) {
      return res.status(404).json({ ok: false, error: 'No se obtuvieron datos para el rango consultado.' });
    }

    return res.json({ ok: true, result });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || 'Error interno en cálculo.' });
  }
});

app.post('/subir', (req, res) => {
  const { files } = req.body || {};

  if (!files || !Array.isArray(files) || files.length === 0) {
    return res.status(400).json({ ok: false, error: 'Body inválido. Se esperaba { files: [{ field, fileName, contentBase64 }] }.' });
  }

  const saved = [];
  let latestPdf = null;
  let latestJson = null;
  for (const f of files) {
    const field = String(f.field || 'archivo');
    const fileName = path.basename(String(f.fileName || `${field}.bin`));
    const contentBase64 = f.contentBase64;

    if (!contentBase64 || typeof contentBase64 !== 'string') {
      return res.status(400).json({ ok: false, error: `Archivo inválido para campo ${field}.` });
    }

    const targetPath = path.join(UPLOAD_DIR, fileName);
    const buf = Buffer.from(contentBase64, 'base64');
    fs.writeFileSync(targetPath, buf);

    if (field === 'informe' || fileName.toLowerCase().endsWith('.pdf')) {
      latestPdf = fileName;
    }
    if (field === 'resultado_analisis' || fileName === 'resultados_analisis.json') {
      latestJson = fileName;
    }

    saved.push({ field, fileName, bytes: buf.length, path: targetPath });
  }

  const metadata = {
    uploadedAt: new Date().toISOString(),
    pdfFile: latestPdf,
    jsonFile: latestJson,
    saved
  };
  fs.writeFileSync(LAST_UPLOAD_PATH, JSON.stringify(metadata, null, 2));

  return res.json({ ok: true, message: 'Archivos recibidos.', saved, metadata });
});

app.listen(PORT, HOST, () => {
  const ips = localIps();
  console.log(`Servidor receptor escuchando en http://${HOST}:${PORT}`);
  if (ips.length) {
    console.log('IPs LAN detectadas:');
    for (const ip of ips) {
      console.log(`- http://${ip}:${PORT}`);
    }
  }
});
