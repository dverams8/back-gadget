const { ChartJSNodeCanvas } = require("chartjs-node-canvas");
const fs         = require("fs");
const getDataset = require("./mysqlConnector");

const chartJSNodeCanvas = new ChartJSNodeCanvas({ width: 1400, height: 600 });

function movingAverage(arr, n) {
    return arr.map((val, i) => {
        const start  = Math.max(0, i - n + 1);
        const window = arr.slice(start, i + 1).filter(v => v != null);
        if (!window.length) return null;
        return window.reduce((a, b) => a + b, 0) / window.length;
    });
}

async function run() {
    const { data, keyToId } = await getDataset([12000221, 12000245], 19000026, 72);

    if (!data.length) {
        console.error("No hay datos");
        return;
    }

    const labels = data.map(d => d.timestamp);

    const powerKeys = [...new Set(
        data.flatMap(d => Object.keys(d).filter(k => k.startsWith("power_kw_")))
    )];
    console.log(`[run] powerKeys detectados:`, powerKeys);

    const colors   = ['red', 'orange', 'green', 'purple', 'brown'];
    const maColors = ['darkred', 'darkorange', 'darkgreen', 'darkviolet', 'saddlebrown'];

    // -----------------------------------------------
    // GRÁFICA 1 — datos en bruto
    // -----------------------------------------------
    const datasets1 = [];

    powerKeys.forEach((key, i) => {
        datasets1.push({
            label:       `Medidor ${keyToId[key]}`,
            data:        data.map(d => d[key] ?? null),
            borderColor: colors[i % colors.length],
            borderWidth: 1.5,
            pointRadius: 0,
            tension:     0.1,
            yAxisID:     'yPower'
        });
    });

    // Potencia total bruta (suma de medidores)
    const rawTotalPower = data.map(d => {
        const values = powerKeys.map(k => d[k] ?? null);
        if (values.every(v => v == null)) return null;
        return values.reduce((sum, v) => sum + (v ?? 0), 0);
    });

    datasets1.push({
        label:       'Potencia Total',
        data:        rawTotalPower,
        borderColor: 'white',
        borderWidth: 2,
        borderDash:  [6, 3],
        pointRadius: 0,
        tension:     0.1,
        yAxisID:     'yPower'
    });

    datasets1.push({
        label:       'flow_m3_min',
        data:        data.map(d => d.flow_m3_min ?? null),
        borderColor: 'blue',
        borderWidth: 1.5,
        pointRadius: 0,
        tension:     0.1,
        yAxisID:     'yFlow'
    });

    const config1 = {
        type: 'line',
        data: { labels, datasets: datasets1 },
        options: {
            responsive: false,
            animation:  false,
            scales: {
                x: {
                    display: true,
                    ticks: { maxTicksLimit: 20, maxRotation: 45, font: { size: 10 } }
                },
                yPower: {
                    type:     'linear',
                    position: 'left',
                    title:    { display: true, text: 'Potencia (kW)' }
                },
                yFlow: {
                    type:     'linear',
                    position: 'right',
                    title:    { display: true, text: 'Caudal (m³/min)' },
                    grid:     { drawOnChartArea: false }
                }
            },
            plugins: {
                legend: { display: true },
                title: {
                    display: true,
                    text:    'Potencia vs Caudal — últimos 30 días',
                    font:    { size: 16 }
                }
            }
        }
    };

    // -----------------------------------------------
    // GRÁFICA 2 — media móvil de 5 valores
    // -----------------------------------------------
    const datasets2 = [];

    powerKeys.forEach((key, i) => {
        const raw = data.map(d => d[key] ?? null);
        datasets2.push({
            label:       `MM5 Medidor ${keyToId[key]}`,
            data:        movingAverage(raw, 5),
            borderColor: maColors[i % maColors.length],
            borderWidth: 1.5,
            pointRadius: 0,
            tension:     0.1,
            yAxisID:     'yPower'
        });
    });

    // Potencia total con MM5
    datasets2.push({
        label:       'MM5 Potencia Total',
        data:        movingAverage(rawTotalPower, 5),
        borderColor: 'white',
        borderWidth: 2,
        borderDash:  [6, 3],
        pointRadius: 0,
        tension:     0.1,
        yAxisID:     'yPower'
    });

    // Caudal con MM5
    const rawFlow = data.map(d => d.flow_m3_min ?? null);
    datasets2.push({
        label:       'MM5 flow_m3_min',
        data:        movingAverage(rawFlow, 5),
        borderColor: 'darkblue',
        borderWidth: 1.5,
        pointRadius: 0,
        tension:     0.1,
        yAxisID:     'yFlow'
    });

    const config2 = {
        type: 'line',
        data: { labels, datasets: datasets2 },
        options: {
            responsive: false,
            animation:  false,
            scales: {
                x: {
                    display: true,
                    ticks: { maxTicksLimit: 20, maxRotation: 45, font: { size: 10 } }
                },
                yPower: {
                    type:     'linear',
                    position: 'left',
                    title:    { display: true, text: 'Potencia (kW)' }
                },
                yFlow: {
                    type:     'linear',
                    position: 'right',
                    title:    { display: true, text: 'Caudal (m³/min)' },
                    grid:     { drawOnChartArea: false }
                }
            },
            plugins: {
                legend: { display: true },
                title: {
                    display: true,
                    text:    'Potencia vs Caudal — Media móvil 5 valores',
                    font:    { size: 16 }
                }
            }
        }
    };

    const [image1, image2] = await Promise.all([
        chartJSNodeCanvas.renderToBuffer(config1),
        chartJSNodeCanvas.renderToBuffer(config2)
    ]);

    fs.writeFileSync("grafica.png",     image1);
    fs.writeFileSync("grafica_mm5.png", image2);

    console.log("Gráfica 1 guardada en grafica.png");
    console.log("Gráfica 2 (MM5) guardada en grafica_mm5.png");
}

run();