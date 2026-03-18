// ---------------------------------------------
// GENERADOR DE DATOS SIMPLIFICADO
// ---------------------------------------------
const getWebInput = require("./webInput");

function generateData() {
    const webConfig = getWebInput();
    
    // Extraer valores de referencia con defaults
    const load_power = webConfig.theoretical?.load_power || 100; // kW máx
    const fdp = webConfig.energy?.fdp || 0.9;
    const operationFlow = webConfig.operation?.flow_m3_min || 10; // m³/min nominal
    
    // Corriente máxima teórica para esa potencia (fórmula trifásica)
    const maxCurrent = (load_power * 1000) / (Math.sqrt(3) * 400 * fdp);
    
    const data = [];
    const numRows = 24*30; // o el número que prefieras
    
    for (let i = 0; i < numRows; i++) {
        const type = i % 4; // 0,1,2,3 para variedad
        
        let row = {
            id: i + 1,
            timestamp: new Date(Date.now() + i * 60000).toISOString()
        };
        
        // caso 0: potencia + caudal
        if (type === 0) {
            row.power_kw = Math.random() * (load_power*2); // entre 0 y load_power
            row.flow_m3_min = operationFlow * (0.8 + Math.random()); // entre 0.8 y 1.2 del nominal
        }
        // caso 1: corriente + caudal
        else if (type === 1) {
            row.current_a = Math.random() * (maxCurrent*2); // entre 0 y maxCurrent
            row.flow_m3_min = operationFlow * (0.8 + Math.random());
        }
        // caso 2: solo potencia
        else if (type === 2) {
            row.power_kw = Math.random() * load_power * 1.1;
        }
        // caso 3: solo corriente
        else {
            row.current_a = Math.random() * maxCurrent * 2;
        }
        
        data.push(row);
    }
    
    return data;
}

module.exports = generateData;