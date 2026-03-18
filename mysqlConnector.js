const mysql = require("mysql");
const util  = require("util");

const pool = mysql.createPool({
    host:            "service.delphospredictive.com",
    user:            "control",
    password:        "N362E6VXDAZO8OG8Uy17S04ipudaq5xT",
    database:        "PerifericoIOT",
    connectionLimit: 10
});
pool.query = util.promisify(pool.query);

async function getSensorConfig(linkEntradaId) {
    console.log(`[getSensorConfig] Consultando config para linkEntradaId=${linkEntradaId}`);

    const rows = await pool.query(`
        SELECT
            lep.NumeroPuerto,
            ms.A,
            ms.B,
            ms.Unidad,
            ms.Tipo,
            ms.TipoEcuacion
        FROM PerifericoIOT.LinkEntradasPerifericos lep
        INNER JOIN PerifericoIOT.LinkTipoModeloSensor ltms ON ltms.id = lep.TipoModeloSensorId
        INNER JOIN PerifericoIOT.ModeloSensor ms ON ms.id = ltms.ModeloSensorId
        WHERE lep.id = ?
    `, [linkEntradaId]);

    console.log(`[getSensorConfig] Filas devueltas: ${rows.length}`);

    if (!rows.length) {
        console.warn(`[getSensorConfig] No se encontró config para linkEntradaId=${linkEntradaId}`);
        return null;
    }

    const { NumeroPuerto, A, B, Unidad, Tipo, TipoEcuacion } = rows[0];
    console.log(`[getSensorConfig] Raw:`, { NumeroPuerto, A, B, Unidad, Tipo, TipoEcuacion });

    const prefixMap = {
        "corriente":   "Cur",
        "voltaje":     "Vol",
        "digital":     "Dig",
        "resistencia": "Res"
    };
    const prefix = prefixMap[Tipo.toLowerCase()] || "Cur";
    const column = `${prefix}${NumeroPuerto}`;

    const unidadMap = {
        "m3/min": "flow_m3_min",
        "a":      "current_a",
        "v":      "voltage_v",
        "bar":    "pressure_bar"
    };
    const outputField = unidadMap[Unidad.toLowerCase().trim()] || "value";

    const config = { column, A, B, TipoEcuacion, outputField };
    console.log(`[getSensorConfig] Config resuelta:`, config);

    return config;
}

function convertValue(raw, A, B, TipoEcuacion) {
    if (raw == null) return null;
    if (TipoEcuacion === "LINEAL") {
        return A * raw + B;
    }
    console.warn(`[convertValue] TipoEcuacion desconocido: "${TipoEcuacion}", devolviendo raw=${raw}`);
    return raw;
}

async function getMedidorData(medidorId) {
    console.log(`[getMedidorData] Consultando medidor idComponente=${medidorId}...`);

    const rows = await pool.query(`
        SELECT idComponente, Fecha as FechaMinuto, PAC_avg as PAC
        FROM MedidoresIOT.LecturasMinutoReducidas
        WHERE idComponente = ?
          AND Fecha >= NOW() - INTERVAL 30 DAY
        ORDER BY Fecha DESC
    `, [medidorId]);

    console.log(`[getMedidorData] idComponente=${medidorId} → ${rows.length} filas`);
    if (rows.length > 0) {
        console.log(`[getMedidorData] Primera:`, rows[0]);
        console.log(`[getMedidorData] Última:`,  rows[rows.length - 1]);
    }

    return rows.map((row) => ({
        timestamp: new Date(row.FechaMinuto).toISOString(),
        power_kw:  row.PAC != null ? row.PAC / 1000 : null
    }));
}

async function getPerifericoData(perifericoId, linkEntradaId) {
    const sensorConfig = await getSensorConfig(linkEntradaId);
    if (!sensorConfig) {
        console.warn(`[getPerifericoData] sensorConfig null para linkEntradaId=${linkEntradaId}`);
    }

    const col = sensorConfig ? `Avg${sensorConfig.column}` : "AvgCur1";
    console.log(`[getPerifericoData] Consultando periférico PerifericoId=${perifericoId}, columna=${col}...`);

    const rows = await pool.query(`
        SELECT PerifericoId, DateMinute, \`${col}\` AS raw_value
        FROM PerifericoIOT.LecturasMinuto
        WHERE PerifericoId = ?
          AND DateMinute >= NOW() - INTERVAL 30 DAY
        ORDER BY DateMinute DESC
    `, [perifericoId]);

    console.log(`[getPerifericoData] PerifericoId=${perifericoId} → ${rows.length} filas`);
    if (rows.length > 0) {
        console.log(`[getPerifericoData] Primera:`, rows[0]);
        console.log(`[getPerifericoData] Última:`,  rows[rows.length - 1]);
    }

    return rows.map((row) => {
        const converted = sensorConfig
            ? convertValue(row.raw_value, sensorConfig.A, sensorConfig.B, sensorConfig.TipoEcuacion)
            : row.raw_value;

        return {
            timestamp: new Date(row.DateMinute).toISOString(),
            [sensorConfig?.outputField || "value"]: converted
        };
    });
}

async function getDataset(MEDIDOR_IDS, PERIFERICO_ID, LINK_ENTRADA_ID) {
    console.log(`[getDataset] Iniciando...`);
    console.log(`[getDataset] IDs resueltos:`, { MEDIDOR_IDS, PERIFERICO_ID, LINK_ENTRADA_ID });

    const [medidoresData, perifericoData] = await Promise.all([
        Promise.all(MEDIDOR_IDS.map((id) => getMedidorData(id))),
        getPerifericoData(PERIFERICO_ID, LINK_ENTRADA_ID)
    ]);

    const mergedMap = new Map();

    const getOrCreate = (ts) => {
        if (!mergedMap.has(ts)) mergedMap.set(ts, { timestamp: ts });
        return mergedMap.get(ts);
    };

    MEDIDOR_IDS.forEach((id, i) => {
        const key = `power_kw_${i + 1}`;
        console.log(`[getDataset] Mergeando medidor ${id} como ${key} (${medidoresData[i].length} filas)`);
        for (const row of medidoresData[i]) {
            getOrCreate(row.timestamp)[key] = row.power_kw;
        }
    });

    console.log(`[getDataset] Mergeando periférico (${perifericoData.length} filas)`);
    for (const row of perifericoData) {
        const entry = getOrCreate(row.timestamp);
        Object.keys(row)
            .filter(k => k !== "timestamp")
            .forEach(k => entry[k] = row[k]);
    }

    const data = Array.from(mergedMap.values())
        .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

    // Buscar campos en todo el array, no solo en data[0]
    const allKeys = [...new Set(data.flatMap(d => Object.keys(d)))];
    console.log(`[getDataset] Total entradas merged: ${data.length}`);
    console.log(`[getDataset] Campos disponibles en todo el dataset:`, allKeys);

    const keyToId = {};
    MEDIDOR_IDS.forEach((id, i) => {
        keyToId[`power_kw_${i + 1}`] = id;
    });

    return { data, keyToId };
}

module.exports = getDataset;