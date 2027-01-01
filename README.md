# Rodillo Mallorca

Página web para recorrer rutas de Mallorca con un rodillo inteligente compatible con FTMS. Conexión y cambios de pendiente comprobados con un Elite Drivo II desde Bluefy en iPhone.

- `index.html`: la app. En iPhone o iPad se abre con el navegador Bluefy; en ordenador o Android, con Chrome.
- `ble.js`: conexión Bluetooth con el rodillo y con el reloj.
- `prueba.html`: prueba de conexión.
- `abrir.html`, `abrir.webmanifest` e `icono/`: icono para la pantalla de inicio, que abre la app dentro de Bluefy.
- `fit.js`: archivo de actividad FIT de cada sesión.
- `entreno.js`: entrenos por tiempo en tres niveles, guiados por pulso o por potencia.
- `rutas/`: datos de cada ruta. Se generan con `datos/genera_ruta.py`, que explica cómo añadir otra. `rutas/rutas.json` es la lista que muestra la app.

Se publica con GitHub Pages desde la rama `main`, carpeta raíz. No hay compilación.

## Datos

- Carretera: © colaboradores de OpenStreetMap, licencia [ODbL](https://opendatacommons.org/licenses/odbl/), obtenida de Overture Maps (versión 2026-12-16.0). `rutas/*.json` se distribuye con esa misma licencia.
- Altitud y relieve: modelo digital del terreno de 2 m del Instituto Geográfico Nacional, CC BY 4.0 scne.es.
