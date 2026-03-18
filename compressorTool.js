// ---------------------------------------------
// IMPORTS
// ---------------------------------------------

// genera datos simulados (base de datos)
const generateData = require("./data")

// configuración que viene de la web
const getWebInput = require("./webInput")


// ---------------------------------------------
// CALCULAR POTENCIA
// ---------------------------------------------
// Convierte los datos de entrada a potencia (kW)
//
// Caso 1 → la potencia ya viene calculada
// Caso 2 → viene la corriente y calculamos potencia
// Caso 3 → no hay datos → potencia 0
// ---------------------------------------------

function calculatePower(row, fdp){

    // potencia directa desde BD
    if(row.power_kw){
        return row.power_kw
    }

    // potencia calculada desde corriente
    if(row.current_a){

        const voltage = 400

        return (Math.sqrt(3) * voltage * row.current_a * fdp) / 1000
    }

    // compresor apagado o dato vacío
    return 0
}


// K-MEANS CLUSTERING (genérico)
// ---------------------------------------------
// Recibe un array de centroides iniciales (de cualquier longitud)
// y devuelve los centroides finales tras iteraciones.
// ---------------------------------------------

function kMeans(powers, initialCentroids, iterations = 10) {
    let centroids = initialCentroids;
    let clusters;

    for (let i = 0; i < iterations; i++) {
        // Inicializar clusters vacíos para cada centroide
        clusters = Array(centroids.length).fill().map(() => []);

        // Asignar cada potencia al centroide más cercano
        for (const p of powers) {
            const distances = centroids.map(c => Math.abs(p - c));
            const idx = distances.indexOf(Math.min(...distances));
            clusters[idx].push(p);
        }

        // Recalcular centroides
        centroids = clusters.map((cluster, i) => {
            if (cluster.length === 0) return centroids[i];
            return cluster.reduce((a, b) => a + b, 0) / cluster.length;
        });
    }

    return { centroids };
}

// ---------------------------------------------
// DETECTAR SI EL DATASET ES MONOESTADO
// ---------------------------------------------
// Si los centroides están demasiado cerca,
// asumimos que solo hay un estado.
// ---------------------------------------------

function isSingleState(centroids){

    const sorted = [...centroids].sort((a,b)=>a-b)

    const d1 = sorted[1] - sorted[0]
    const d2 = sorted[2] - sorted[1]

    return (d1 < 7 && d2 < 7)
}


// ---------------------------------------------
// ASIGNAR CENTROIDES A ESTADOS
// ---------------------------------------------

function assignStatesFromCentroids(centroids){

    const sorted = [...centroids].sort((a,b)=>a-b)

    return {
        OFF:sorted[0],
        IDLE:sorted[1],
        LOAD:sorted[2]
    }
}


// ---------------------------------------------
// IDENTIFICAR ESTADO USANDO MODELO TEÓRICO
// ---------------------------------------------
// Se usa cuando el dataset es monoestado.
// ---------------------------------------------

function identifyStateFromTheory(meanPower,theory){

    const dLoad = Math.abs(meanPower-theory.load_power)
    const dIdle = Math.abs(meanPower-theory.idle_power)
    const dOff = Math.abs(meanPower-0)

    const min = Math.min(dLoad,dIdle,dOff)

    if(min === dLoad) return "LOAD"
    if(min === dIdle) return "IDLE"

    return "OFF"
}


function processData(rows, webConfig) {
    // =========================================
    // 1. VALIDAR CAMPOS OBLIGATORIOS
    // =========================================
    if (!webConfig?.energy?.price_kwh) {
        throw new Error("El campo 'energy.price_kwh' es obligatorio");
    }

    const compressorType = webConfig.compressor_type || "ONOFF";

    // =========================================
    // 2. EXTRAER CONFIGURACIÓN CON DEFAULTS
    // =========================================
    const price_kwh = webConfig.energy.price_kwh;
    const fdp = webConfig.energy?.fdp ?? 0.85;
    const operationFlow = webConfig.operation?.flow_m3_min ?? null;
    const compressor_price = webConfig.investment?.compressor_price ?? null;

    // Variables específicas según tipo
    let load_power, idle_power;
    let vsdCurve = null;
    let originalVsdCurve = null;
    const offThreshold = 5; // kW por debajo del cual consideramos OFF

    if (compressorType === "ONOFF") {
        // ONOFF: requiere load_power (idle_power opcional)
        if (!webConfig?.theoretical?.load_power) {
            throw new Error("El campo 'theoretical.load_power' es obligatorio para ONOFF");
        }
        load_power = webConfig.theoretical.load_power;
        idle_power = webConfig.theoretical?.idle_power ?? load_power * 0.3;
    } else { // VSD
        // VSD: requiere vsd_curve con puntos { flow, power }
        vsdCurve = webConfig.vsd_curve;
        if (!vsdCurve || vsdCurve.length === 0) {
            throw new Error("Para compresores VSD se requiere 'vsd_curve' con al menos un punto");
        }
        // Ordenar por caudal
        vsdCurve = [...vsdCurve].sort((a, b) => a.flow - b.flow);

        // Opcional: curva original para wear
        if (webConfig.original_vsd_curve) {
            originalVsdCurve = [...webConfig.original_vsd_curve].sort((a, b) => a.flow - b.flow);
        }

        // Valores por defecto para compatibilidad (no se usan en VSD)
        load_power = vsdCurve[vsdCurve.length - 1].power;
        idle_power = vsdCurve[0].power;
    }

    // Datos del compresor original (ONOFF)
    const original_load = webConfig.original?.load_power;
    const original_idle = webConfig.original?.idle_power;

    // =========================================
    // 3. CALCULAR POTENCIA REAL
    // =========================================
    const powers = rows.map(row => calculatePower(row, fdp));

    // =========================================
    // 4. DETECCIÓN DE ESTADOS (según tipo)
    // =========================================
    let states = [];

    if (compressorType === "ONOFF") {
        // --- Lógica ONOFF original ---
        const initialCentroids = [0, idle_power, load_power];
        const { centroids } = kMeans(powers, initialCentroids);

        if (isSingleState(centroids)) {
            const meanPower = powers.reduce((a, b) => a + b, 0) / powers.length;
            const state = identifyStateFromTheory(meanPower, { idle_power, load_power });
            states = powers.map(() => state);
        } else {
            const centers = assignStatesFromCentroids(centroids);
            states = powers.map(p => {
                const dOff = Math.abs(p - centers.OFF);
                const dIdle = Math.abs(p - centers.IDLE);
                const dLoad = Math.abs(p - centers.LOAD);
                const min = Math.min(dOff, dIdle, dLoad);
                if (min === dOff) return "OFF";
                if (min === dIdle) return "IDLE";
                return "LOAD";
            });
        }
    } else { // VSD
        // Solo distinguimos OFF/ON por umbral de potencia
        states = powers.map(p => (p <= offThreshold) ? "OFF" : "ON");
    }

    // =========================================
    // 5. FUNCIÓN DE INTERPOLACIÓN (caudal -> potencia)
    // =========================================
    function getPowerFromFlow(curve, flow) {
        if (!curve || curve.length === 0) return null;
        if (flow <= 0) return 0;
        const first = curve[0];
        const last = curve[curve.length - 1];

        if (flow <= first.flow) {
            // Extrapolar hacia abajo (asumiendo potencia 0 a caudal 0)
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

    // =========================================
    // 6. CÁLCULOS POR FILA
    // =========================================
    let totalRealCost = 0;
    let totalTheoreticalCost = 0;

    // Acumuladores ONOFF
    let totalScoreLoad = 0, countScoreLoad = 0;
    let totalScoreIdle = 0, countScoreIdle = 0;
    let totalWearLoad = 0, countWearLoad = 0;
    let totalWearIdle = 0, countWearIdle = 0;

    // Acumuladores VSD
    let totalEfficiencyScore = 0, countEfficiency = 0;
    let totalWearScore = 0, countWear = 0;

    const result = rows.map((row, i) => {
        const power = powers[i];
        const state = states[i];

        // Determinar flujo usado (real o nominal)
        let flowUsed = null;
        if (row.flow_m3_min && row.flow_m3_min > 0) {
            flowUsed = row.flow_m3_min;
        } else if (operationFlow && operationFlow > 0) {
            flowUsed = operationFlow;
        }

        let powerExpected = 0;
        let sec = null;
        let euro_m3 = null;
        let euro_idle = null;
        let score_load = null;
        let score_idle = null;
        let wear_load = null;
        let wear_idle = null;

        if (compressorType === "ONOFF") {
            // Potencia esperada según estado
            if (state === 'OFF') powerExpected = 0;
            else if (state === 'IDLE') powerExpected = idle_power;
            else if (state === 'LOAD') powerExpected = load_power;

            // SEC y euro/m3 (solo si hay flujo y potencia)
            if (flowUsed && power > 0) {
                sec = power / flowUsed;
                euro_m3 = sec * price_kwh;
            }

            // Score de eficiencia (solo en LOAD)
            if (state === "LOAD" && powerExpected > 0 && power > 0) {
                score_load = Math.min(10, 10 * (powerExpected / power));
            }

            // Wear
            if (state === "LOAD" && original_load && original_load > 0 && power > 0) {
                wear_load = Math.min(10, 10 * (original_load / power));
            }
            if (state === "IDLE" && original_idle && original_idle > 0 && power > 0) {
                wear_idle = Math.min(10, 10 * (original_idle / power));
            }

            // Euro idle
            if (state === "IDLE") {
                euro_idle = power * price_kwh;
            }

            // Acumular costes
            totalRealCost += power * price_kwh;
            totalTheoreticalCost += powerExpected * price_kwh;

            // Acumular scores
            if (state === "LOAD") {
                if (score_load !== null) {
                    totalScoreLoad += score_load;
                    countScoreLoad++;
                }
                if (wear_load !== null) {
                    totalWearLoad += wear_load;
                    countWearLoad++;
                }
            } else if (state === "IDLE") {
                if (score_load !== null) {
                    score_idle = score_load;
                    totalScoreIdle += score_idle;
                    countScoreIdle++;
                }
                if (wear_idle !== null) {
                    totalWearIdle += wear_idle;
                    countWearIdle++;
                }
                score_load = null; // separamos campos
            }
        } else { // VSD
            if (state !== "OFF") {
                if (flowUsed) {
                    // Potencia esperada del objetivo según caudal
                    powerExpected = getPowerFromFlow(vsdCurve, flowUsed) || 0;

                    // Calcular SEC real y objetivo
                    const secReal = power / flowUsed;
                    const secObj = powerExpected / flowUsed;
                    if (secObj > 0 && secReal > 0) {
                        score_load = Math.min(10, 10 * (secObj / secReal));
                    }

                    // Wear con curva original
                    if (originalVsdCurve) {
                        const powerOriginal = getPowerFromFlow(originalVsdCurve, flowUsed);
                        if (powerOriginal && powerOriginal > 0 && power > 0) {
                            wear_load = Math.min(10, 10 * (powerOriginal / power));
                        }
                    }

                    // Euro/m3
                    euro_m3 = secReal * price_kwh;
                }

                // Acumular costes
                totalRealCost += power * price_kwh;
                totalTheoreticalCost += powerExpected * price_kwh;

                // Acumular scores
                if (score_load !== null) {
                    totalEfficiencyScore += score_load;
                    countEfficiency++;
                }
                if (wear_load !== null) {
                    totalWearScore += wear_load;
                    countWear++;
                }
            } else {
                // OFF
                totalRealCost += power * price_kwh; // normalmente ~0
                totalTheoreticalCost += 0;
            }

            // SEC (si hay flujo y potencia)
            if (flowUsed && power > 0) {
                sec = power / flowUsed;
                // Si ya asignamos euro_m3 antes, no sobreescribir
                if (state === "OFF") {
                    euro_m3 = sec * price_kwh;
                }
            }
        }

        return {
            timestamp: row.timestamp,
            power_kw: power,
            flow_m3_min: row.flow_m3_min ?? null,
            state: state,
            SEC_kWh_m3: sec,
            euro_m3: euro_m3,
            euro_idle: euro_idle,
            score_load: score_load,
            score_idle: score_idle,
            wear_score_load: wear_load,
            wear_score_idle: wear_idle
        };
    });

    // =========================================
    // 7. COSTES ANUALES Y AHORROS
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
    // 8. PORCENTAJES Y PROMEDIOS
    // =========================================
    let offCount = 0, runningCount = 0;
    let loadCount = 0, idleCount = 0;

    for (const r of result) {
        if (r.state === "OFF") {
            offCount++;
        } else {
            runningCount++;
            if (compressorType === "ONOFF") {
                if (r.state === "LOAD") loadCount++;
                else if (r.state === "IDLE") idleCount++;
            }
        }
    }
    const total = result.length;
    const percentOFF = (offCount / total) * 100;

    let percentLOAD, percentIDLE;
    let avg_score_load, avg_score_idle, avg_wear_load, avg_wear_idle;

    if (compressorType === "ONOFF") {
        percentLOAD = (loadCount / total) * 100;
        percentIDLE = (idleCount / total) * 100;
        avg_score_load = countScoreLoad > 0 ? totalScoreLoad / countScoreLoad : null;
        avg_score_idle = countScoreIdle > 0 ? totalScoreIdle / countScoreIdle : null;
        avg_wear_load = countWearLoad > 0 ? totalWearLoad / countWearLoad : null;
        avg_wear_idle = countWearIdle > 0 ? totalWearIdle / countWearIdle : null;
    } else { // VSD
        percentLOAD = (runningCount / total) * 100; // tiempo en ON
        percentIDLE = 0;
        avg_score_load = countEfficiency > 0 ? totalEfficiencyScore / countEfficiency : null;
        avg_score_idle = null;
        avg_wear_load = countWear > 0 ? totalWearScore / countWear : null;
        avg_wear_idle = null;
    }

    // =========================================
    // 9. RESULTADO FINAL
    // =========================================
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
            avg_score_idle,
            avg_wear_load,
            avg_wear_idle
        }
    };
}
// ---------------------------------------------
// PIPELINE PRINCIPAL
// ---------------------------------------------

function runPipeline(){

    const rows=generateData()

    const webConfig=getWebInput()

    const processed=processData(rows,webConfig)

    console.log(JSON.stringify(processed,null,2))
}

runPipeline()