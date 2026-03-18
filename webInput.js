// ---------------------------------------------
// webInput.js
// ---------------------------------------------
// Configuración separada para el compresor analizado (datos reales)
// y el compresor objetivo (a comprar). Pueden ser de tipos distintos.
// ---------------------------------------------

function getWebInput() {
    // Tipo del compresor ANALIZADO (del que tenemos datos)
    const tipoAnalizado = "VSD"; // "ONOFF" o "VSD"
    // Tipo del compresor OBJETIVO (el que se quiere comprar)
    const tipoObjetivo = "VSD";    // "ONOFF" o "VSD"

    // IDs de los dispositivos (igual que antes)
    const ids = {
        medidorIds: [12000221, 12000245],
        compresorId: 12000221,
        perifericoId: 19000026,
        linkEntradaId: 72,
        compresorObjetivo: 14500001
    };

    // Configuración base común
    const baseConfig = {
        energy: {
            price_kwh: 0.15,
            fdp: 0.85
        },
        operation: {
            flow_m3_min: 30
        },
        investment: {
            compressor_price: 10000
        }
    };

    // Configuración del compresor ANALIZADO
    const analizado = {
        tipo: tipoAnalizado,
        ...(tipoAnalizado === "ONOFF"
            ? {
                theoretical: { load_power: 140, idle_power: 42 },
                original: { load_power: 166, idle_power: 50 } // opcional
              }
            : {
                vsd_curve: [
                    { flow: 0, power: 5 },
                    { flow: 15, power: 70 },
                    { flow: 30, power: 140 }
                ],
                original_vsd_curve: [
                    { flow: 0, power: 8 },
                    { flow: 15, power: 80 },
                    { flow: 40, power: 166 }
                ]
              })
    };

    // Configuración del compresor OBJETIVO
    const objetivo = {
        tipo: tipoObjetivo,
        ...(tipoObjetivo === "ONOFF"
            ? {
                theoretical: { load_power: 140, idle_power: 39 } // ejemplo más eficiente
              }
            : {
                vsd_curve: [
                    { flow: 0, power: 4 },
                    { flow: 15, power: 65 },
                    { flow: 40, power: 150 }
                ]
              })
    };

    return {
        ...baseConfig,
        ids,
        analizado,
        objetivo
    };
}

module.exports = getWebInput;