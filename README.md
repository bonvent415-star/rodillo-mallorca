# Rodillo Mallorca

Página web para recorrer subidas de Mallorca con un rodillo inteligente compatible con FTMS. Conexión y cambios de pendiente comprobados con un Elite Drivo II desde Bluefy en iPhone.

- `index.html`: la app. En iPhone o iPad se abre con el navegador Bluefy; en ordenador o Android, con Chrome.
- `ble.js`: conexión Bluetooth con el rodillo y con el reloj.
- `prueba.html`: prueba de conexión.
- `rutas/`: datos de cada subida. Se generan con `datos/genera_ruta.py`.

Se publica con GitHub Pages desde la rama `main`, carpeta raíz. No hay compilación.

## Datos

- Carretera: © colaboradores de OpenStreetMap, licencia [ODbL](https://opendatacommons.org/licenses/odbl/), obtenida de Overture Maps (versión 2026-12-16.0). `rutas/*.json` se distribuye con esa misma licencia.
- Altitud y relieve: modelo digital del terreno de 2 m del Instituto Geográfico Nacional, CC BY 4.0 scne.es.
