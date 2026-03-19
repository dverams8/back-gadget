// ---------------------------------------------
// compressorToolMysql.js
// ---------------------------------------------
// Herramienta de análisis energético para compresores.
// Soporta múltiples compresores en paralelo, pero solo calcula en detalle
// el compresor indicado (los demás se usan para repartir el caudal total).
// Ahora el score de eficiencia (score_load) se basa en el SEC para todos los tipos.
// ---------------------------------------------

const fs = require("fs");
const getWebInput = require("./webInput");
const getDataset = require("./mysqlConnector");

// ------------------------------------------------------------
// FUNCIONES AUXILIARES DE CÁLCULO
// ------------------------------------------------------------

function calculatePower(row, fdp) {
    if (row.power_kw) return row.power_kw;
    if (row.current_a) {
        const voltage = 400;
        return (Math.sqrt(3) * voltage * row.current_a * fdp) / 1000;
    }
    return 0;
}

function kMeans(powers, initialCentroids, iterations = 10) {
    let centroids = initialCentroids;
    let clusters;
    for (let i = 0; i < iterations; i++) {
        clusters = Array(centroids.length).fill().map(() => []);
        for (const p of powers) {
            const distances = centroids.map(c => Math.abs(p - c));
            const idx = distances.indexOf(Math.min(...distances));
            clusters[idx].push(p);
        }
        centroids = clusters.map((cluster, i) => {
            if (cluster.length === 0) return centroids[i];
            return cluster.reduce((a, b) => a + b, 0) / cluster.length;
        });
    }
    return { centroids };
}

function clusteringModificado(powers, load_power, idle_power) {
    const offThreshold = load_power * 0.10;
    const offIndices = [];
    const candidatePowers = [];
    const candidateIndices = [];

    for (let i = 0; i < powers.length; i++) {
        if (powers[i] <= offThreshold) {
            offIndices.push(i);
        } else {
            candidatePowers.push(powers[i]);
            candidateIndices.push(i);
        }
    }

    const states = new Array(powers.length);
    for (const idx of offIndices) states[idx] = "OFF";

    if (candidatePowers.length === 0) {
        return { states, centroids: [0, idle_power, load_power] };
    }

    const initialCentroids = [idle_power, load_power];
    const { centroids } = kMeans(candidatePowers, initialCentroids);
    const sortedCentroids = [...centroids].sort((a, b) => a - b);
    const idleCentroid = sortedCentroids[0];
    const loadCentroid = sortedCentroids[1];

    for (let j = 0; j < candidatePowers.length; j++) {
        const p = candidatePowers[j];
        const originalIdx = candidateIndices[j];
        const dIdle = Math.abs(p - idleCentroid);
        const dLoad = Math.abs(p - loadCentroid);
        states[originalIdx] = dIdle <= dLoad ? "IDLE" : "LOAD";
    }
    return { states, centroids: [0, idleCentroid, loadCentroid] };
}

function getPowerFromFlow(curve, flow) {
    if (!curve || curve.length === 0) return null;
    if (flow <= 0) return 0;
    const first = curve[0];
    const last = curve[curve.length - 1];

    if (flow <= first.flow) {
        if (first.flow === 0) return first.power;
        return (flow / first.flow) * first.power;
    }
    if (flow >= last.flow) {
        if (curve.length === 1) return last.power;
        const prev = curve[curve.length - 2];
        const slope = (last.power - prev.power) / (last.flow - prev.flow);
        return last.power + slope * (flow - last.flow);
    }

    for (let i = 0; i < curve.length - 1; i++) {
        const p1 = curve[i];
        const p2 = curve[i + 1];
        if (flow >= p1.flow && flow <= p2.flow) {
            const t = (flow - p1.flow) / (p2.flow - p1.flow);
            return p1.power + t * (p2.power - p1.power);
        }
    }
    return last.power;
}

// ------------------------------------------------------------
// PROCESAMIENTO PRINCIPAL (adaptado para tipos distintos)
// ------------------------------------------------------------
function processData(rows, webConfig, analizadoIndex) {
    // =========================================
    // 1. Validar campos obligatorios
    // =========================================
    if (!webConfig?.energy?.price_kwh) {
        throw new Error("El campo 'energy.price_kwh' es obligatorio");
    }
    if (!webConfig?.analizado || !webConfig?.objetivo) {
        throw new Error("Faltan configuraciones de analizado u objetivo");
    }

    const price_kwh = webConfig.energy.price_kwh;
    const fdp = webConfig.energy?.fdp ?? 0.85;
    const operationFlow = webConfig.operation?.flow_m3_min ?? null;
    const compressor_price = webConfig.investment?.compressor_price ?? null;

    // =========================================
    // 2. Parámetros del compresor ANALIZADO (para detección de estados)
    // =========================================
    const analizado = webConfig.analizado;
    const tipoAnalizado = analizado.tipo;
    let load_power_analizado, idle_power_analizado;
    let vsdCurveAnalizado = null;
    let originalVsdCurveAnalizado = null;
    let offThresholdVSD = 5; // valor por defecto (mínimo)

    if (tipoAnalizado === "ONOFF") {
        if (!analizado.theoretical?.load_power) {
            throw new Error("Falta load_power del analizado ONOFF");
        }
        load_power_analizado = analizado.theoretical.load_power;
        idle_power_analizado = analizado.theoretical?.idle_power ?? load_power_analizado * 0.3;
    } else { // VSD analizado
        vsdCurveAnalizado = analizado.vsd_curve;
        if (!vsdCurveAnalizado || vsdCurveAnalizado.length === 0) {
            throw new Error("Falta vsd_curve del analizado VSD");
        }
        vsdCurveAnalizado = [...vsdCurveAnalizado].sort((a, b) => a.flow - b.flow);
        if (analizado.original_vsd_curve) {
            originalVsdCurveAnalizado = [...analizado.original_vsd_curve].sort((a, b) => a.flow - b.flow);
        }
        // Calcular umbral OFF: 10% de la potencia máxima, mínimo 5 kW
        const maxPower = vsdCurveAnalizado[vsdCurveAnalizado.length - 1].power;
        offThresholdVSD = Math.max(5, maxPower * 0.2);
        load_power_analizado = maxPower; // se usa para referencia (no crítico)
        idle_power_analizado = vsdCurveAnalizado[0].power;
    }

    // =========================================
    // 3. Parámetros del compresor OBJETIVO (para potencia esperada)
    // =========================================
    const objetivo = webConfig.objetivo;
    const tipoObjetivo = objetivo.tipo;
    let load_power_objetivo, idle_power_objetivo;
    let vsdCurveObjetivo = null;

    if (tipoObjetivo === "ONOFF") {
        if (!objetivo.theoretical?.load_power) {
            throw new Error("Falta load_power del objetivo ONOFF");
        }
        load_power_objetivo = objetivo.theoretical.load_power;
        idle_power_objetivo = objetivo.theoretical?.idle_power ?? load_power_objetivo * 0.3;
    } else { // VSD objetivo
        vsdCurveObjetivo = objetivo.vsd_curve;
        if (!vsdCurveObjetivo || vsdCurveObjetivo.length === 0) {
            throw new Error("Falta vsd_curve del objetivo VSD");
        }
        vsdCurveObjetivo = [...vsdCurveObjetivo].sort((a, b) => a.flow - b.flow);
        load_power_objetivo = vsdCurveObjetivo[vsdCurveObjetivo.length - 1].power;
        idle_power_objetivo = vsdCurveObjetivo[0].power; // para idle si aplica
    }

    // =========================================
    // 4. Calcular potencias reales del analizado
    // =========================================
    const powersAnalizado = rows.map(row => row.powers[analizadoIndex]);

    // =========================================
    // 5. Determinar estados del compresor ANALIZADO
    // =========================================
    let estadosAnalizado = null;
    if (tipoAnalizado === "ONOFF") {
        const result = clusteringModificado(powersAnalizado, load_power_analizado, idle_power_analizado);
        estadosAnalizado = result.states;
    } else { // VSD analizado
        estadosAnalizado = powersAnalizado.map(p => (p <= offThresholdVSD) ? "OFF" : "ON");
    }

    // Estados de todos los compresores (para reparto de caudal)
    const numCompresores = rows[0].powers.length;
    const estadosPorFila = rows.map((row, idxFila) => {
        const potencias = row.powers;
        const estados = new Array(numCompresores);

        for (let i = 0; i < numCompresores; i++) {
            if (i === analizadoIndex) {
                estados[i] = estadosAnalizado[idxFila];
            } else {
                // Reglas simples para los demás, según el tipo del analizado
                if (tipoAnalizado === "ONOFF") {
                    if (potencias[i] <= 0.1 * load_power_analizado) {
                        estados[i] = "OFF";
                    } else if (potencias[i] <= 0.5 * load_power_analizado) {
                        estados[i] = "IDLE";
                    } else {
                        estados[i] = "LOAD";
                    }
                } else {
                    estados[i] = (potencias[i] <= offThresholdVSD) ? "OFF" : "ON";
                }
            }
        }
        return estados;
    });

    // =========================================
    // 6. Cálculos por fila para el compresor analizado
    // =========================================
    let totalRealCost = 0;
    let totalTheoreticalCost = 0;
    let totalScoreLoad = 0, countScoreLoad = 0;
    let totalWearLoad = 0, countWearLoad = 0;

    const result = rows.map((row, idxFila) => {
        const potencias = row.powers;
        const estados = estadosPorFila[idxFila];
        const caudalTotal = row.flowTotal || operationFlow;

        const powerAnalizado = potencias[analizadoIndex];
        const estadoAnalizado = estados[analizadoIndex];

        // Suma de potencias de compresores en carga (LOAD para ONOFF, ON para VSD)
        let sumaPotenciaCarga = 0;
        for (let i = 0; i < numCompresores; i++) {
            if (tipoAnalizado === "ONOFF") {
                if (estados[i] === "LOAD") sumaPotenciaCarga += potencias[i];
            } else {
                if (estados[i] === "ON") sumaPotenciaCarga += potencias[i];
            }
        }

        // Caudal individual del analizado (si está en carga y hay caudal total)
        let caudalIndividual = null;
        if (caudalTotal && caudalTotal > 0 && sumaPotenciaCarga > 0) {
            if ((tipoAnalizado === "ONOFF" && estadoAnalizado === "LOAD") ||
                (tipoAnalizado === "VSD" && estadoAnalizado === "ON")) {
                caudalIndividual = (powerAnalizado / sumaPotenciaCarga) * caudalTotal;
            }
        }

        let flowUsed = caudalIndividual || (operationFlow && operationFlow > 0 ? operationFlow : null);

        // =========================================
        // Potencia esperada según el OBJETIVO
        // =========================================
        let powerExpected = 0;
        if (tipoObjetivo === "ONOFF") {
            if (estadoAnalizado === 'OFF') powerExpected = 0;
            else if (estadoAnalizado === 'IDLE') powerExpected = idle_power_objetivo;
            else if (estadoAnalizado === 'LOAD' || (tipoAnalizado === "VSD" && estadoAnalizado === "ON")) {
                powerExpected = load_power_objetivo;
            }
        } else { // VSD objetivo
            if (estadoAnalizado === 'OFF') {
                powerExpected = 0;
            } else {
                const flowParaObj = flowUsed || operationFlow;
                if (flowParaObj && flowParaObj > 0) {
                    powerExpected = getPowerFromFlow(vsdCurveObjetivo, flowParaObj) || 0;
                } else {
                    // Si no hay caudal, usar potencia en vacío (primer punto de la curva)
                    powerExpected = vsdCurveObjetivo && vsdCurveObjetivo.length > 0 ? vsdCurveObjetivo[0].power : 0;
                }
            }
        }

        // =========================================
        // Cálculos específicos
        // =========================================
        let sec = null;
        let euro_m3 = null;
        let euro_idle = null;
        let score_load = null;
        let score_idle = null;
        let wear_load = null;

        let secObj = null;
        let euro_m3_obj = null;
        if (flowUsed && powerAnalizado > 0) {
            if ((tipoAnalizado === "ONOFF" && estadoAnalizado === "LOAD") ||
                (tipoAnalizado === "VSD" && estadoAnalizado === "ON")) {
                sec = powerAnalizado / flowUsed; // SEC real
                euro_m3 = sec * price_kwh;

                // Calcular SEC objetivo usando powerExpected (si es > 0)
                if (powerExpected > 0) {
                    secObj = powerExpected / flowUsed;
                    euro_m3_obj = secObj * price_kwh;
                    score_load = Math.min(10, 10 * (secObj / sec));
                }
            }
        }
        // Score idle (solo para ONOFF analizado en IDLE)
        if (tipoAnalizado === "ONOFF" && estadoAnalizado === "IDLE" && idle_power_objetivo > 0 && powerAnalizado > 0) {
            // En idle no hay producción, no se puede calcular SEC, pero podemos comparar potencias
            score_idle = Math.min(10, 10 * (idle_power_objetivo / powerAnalizado));
        }

        // Wear (comparar con original del analizado si existe)
        if (tipoAnalizado === "ONOFF") {
            if (estadoAnalizado === "LOAD" && analizado.original?.load_power && powerAnalizado > 0) {
                wear_load = Math.min(10, 10 * (analizado.original.load_power / powerAnalizado));
            }
        } else { // VSD analizado
            if (estadoAnalizado !== "OFF" && originalVsdCurveAnalizado && flowUsed) {
                const powerOriginal = getPowerFromFlow(originalVsdCurveAnalizado, flowUsed);
                if (powerOriginal && powerOriginal > 0 && powerAnalizado > 0) {
                    wear_load = Math.min(10, 10 * (powerOriginal / powerAnalizado));
                }
            }
        }

        // Euro idle (coste en vacío, solo para ONOFF analizado en IDLE)
        if (tipoAnalizado === "ONOFF" && estadoAnalizado === "IDLE") {
            euro_idle = powerAnalizado * price_kwh;
        }

        // Acumular costes
        totalRealCost += powerAnalizado * price_kwh;
        totalTheoreticalCost += powerExpected * price_kwh;

        // Acumular scores según el estado
        if (estadoAnalizado === "LOAD" || (tipoAnalizado === "VSD" && estadoAnalizado === "ON")) {
            if (score_load !== null) {
                totalScoreLoad += score_load;
                countScoreLoad++;
            }
            if (wear_load !== null) {
                totalWearLoad += wear_load;
                countWearLoad++;
            }
        }

        return {
            timestamp: row.timestamp,
            power_kw: powerAnalizado,
            flow_m3_min: flowUsed,
            state: estadoAnalizado,
            SEC_kWh_m3: sec,               // SEC real
            SEC_objetivo: secObj,           // SEC del compresor objetivo
            euro_m3: euro_m3,               // coste real por m³
            euro_m3_objetivo: euro_m3_obj,  // coste teórico por m³
            euro_idle: euro_idle,
            score_load: score_load,
            wear_score_load: wear_load,
        };
    });

    // =========================================
    // 7. Costes anuales y ahorros
    // =========================================
    const hoursPerYear = 8760;
    const avgRealCost = totalRealCost / rows.length;
    const avgTheoCost = totalTheoreticalCost / rows.length;
    const annualRealCost = avgRealCost * hoursPerYear;
    const annualTheoCost = avgTheoCost * hoursPerYear;
    const savings = annualRealCost - annualTheoCost;

    let roi = null;
    let payback = null;
    if (compressor_price && compressor_price > 0 && savings > 0) {
        roi = savings / compressor_price;
        payback = compressor_price / savings;
    }

    // =========================================
    // 8. Porcentajes y promedios
    // =========================================
    let offCount = 0, runningCount = 0;
    let loadCount = 0, idleCount = 0;

    for (const r of result) {
        if (r.state === "OFF") {
            offCount++;
        } else {
            runningCount++;
            if (tipoAnalizado === "ONOFF") {
                if (r.state === "LOAD") loadCount++;
                else if (r.state === "IDLE") idleCount++;
            }
        }
    }
    const total = result.length;
    const percentOFF = (offCount / total) * 100;

    let percentLOAD, percentIDLE;
    let avg_score_load, avg_wear_load;

    if (tipoAnalizado === "ONOFF") {
        percentLOAD = (loadCount / total) * 100;
        percentIDLE = (idleCount / total) * 100;
        avg_score_load = countScoreLoad > 0 ? totalScoreLoad / countScoreLoad : null;
        avg_wear_load = countWearLoad > 0 ? totalWearLoad / countWearLoad : null;
    } else {
        percentLOAD = (runningCount / total) * 100;
        percentIDLE = 0;
        avg_score_load = countScoreLoad > 0 ? totalScoreLoad / countScoreLoad : null;
        avg_wear_load = countWearLoad > 0 ? totalWearLoad / countWearLoad : null;
    }

    return {
        data: result,
        summary: {
            annualRealCost,
            annualTheoCost,
            savings,
            roi,
            payback,
            percent_LOAD: percentLOAD,
            percent_IDLE: percentIDLE,
            percent_OFF: percentOFF,
            avg_score_load,
            avg_wear_load,
            price_kwh: price_kwh
        }
    };
}

// ------------------------------------------------------------
// PIPELINE PRINCIPAL
// ------------------------------------------------------------
async function runPipeline(medidorIds, compresorId, perifericoId, linkEntradaId, webConfigOverride = null) {
    try {
        const webConfig = webConfigOverride || getWebInput();
        const dataset = await getDataset(medidorIds, perifericoId, linkEntradaId);
        const { data, keyToId } = dataset;

        const compresorKeys = Object.keys(keyToId);
        let analizadoIndex = -1;
        for (let i = 0; i < compresorKeys.length; i++) {
            if (keyToId[compresorKeys[i]] === compresorId) {
                analizadoIndex = i;
                break;
            }
        }
        if (analizadoIndex === -1) {
            throw new Error(`Compresor ID ${compresorId} no encontrado en los datos`);
        }

        const rows = data.map(entry => {
            const powers = compresorKeys.map(key => entry[key] || 0);
            return {
                timestamp: entry.timestamp,
                powers: powers,
                flowTotal: entry.flow_m3_min || null
            };
        }).filter(row => row.powers.some(p => p > 0));

        if (rows.length === 0) {
            return null;
        }
        // Después de obtener rows y antes de llamar a processData
        const operationFlow = webConfig.operation?.flow_m3_min;
        let lastFlow = null;
        for (let i = 0; i < rows.length; i++) {
            if (rows[i].flowTotal === null || rows[i].flowTotal === 0) {
                if (lastFlow !== null) {
                    rows[i].flowTotal = lastFlow; // usar caudal de la fila anterior
                } else if (operationFlow) {
                    rows[i].flowTotal = operationFlow; // primera fila sin caudal: usar nominal
                }
                // si no hay operationFlow, se queda null y se manejará en processData
            } else {
                lastFlow = rows[i].flowTotal; // actualizar último caudal válido
            }
        }

        const processed = processData(rows, webConfig, analizadoIndex);
        processed.summary.ids = {
            analizado: compresorId,
            objetivo: webConfig.ids?.compresorObjetivo || null,
            todos: [medidorIds,perifericoId],
            otros: medidorIds.filter(id => id !== compresorId)
        };

        return processed;
    } catch (error) {
        throw error;
    }
}

// ------------------------------------------------------------
// AUTO‑EJECUCIÓN AL LLAMAR AL SCRIPT
// ------------------------------------------------------------
if (require.main === module) {
    (async () => {
        try {
            const webConfig = getWebInput();
            const { medidorIds, compresorId, perifericoId, linkEntradaId } = webConfig.ids;
            const resultado = await runPipeline(medidorIds, compresorId, perifericoId, linkEntradaId);
            if (resultado) {
                fs.writeFileSync("resultados_analisis.json", JSON.stringify(resultado, null, 2));
            } else {
                fs.writeFileSync("resultados_analisis.json", JSON.stringify({ error: "No se obtuvieron datos" }, null, 2));
            }
        } catch (error) {
            fs.writeFileSync("resultados_analisis.json", JSON.stringify({ error: error.message }, null, 2));
        }
    })();
}

// ------------------------------------------------------------
// EXPORTAR FUNCIONES
// ------------------------------------------------------------
module.exports = {
    runPipeline,
    processData,
    calculatePower,
    kMeans,
    clusteringModificado,
    getPowerFromFlow
};