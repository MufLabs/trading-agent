# EMPIEZA AQUÍ — guía para alguien que no es programador ni trader

Esta guía está escrita para que puedas usar el proyecto **sin cometer errores**.
No necesitas saber programar. No necesitas saber de bolsa.

---

## Regla de oro

> **Nada de lo que hay aquí es dinero real.**
> Es un simulador. Si en algún momento el sistema te pide una tarjeta, una cuenta
> de broker real o te promete ganancias, **detente**: eso no es este proyecto.

---

## 1. Qué es esto, en palabras simples

Imagina una mesa de operaciones de juguete:

- Un **robot** mira una cuenta falsa de bolsa (dinero ficticio).
- Un **asesor** (la IA) le sugiere: “compra esto”, “vende aquello” o “no hagas nada”.
- Un **árbitro** revisa la sugerencia con reglas fijas. Si algo no cuadra, la rechaza.
- Si todo está bien, el robot hace una operación **ficticia** y la anota en un cuaderno.

Ese cuaderno es lo que ves en la pantalla: cada decisión, con su motivo.

**Lo más importante:** el proyecto fue construido para **negarse a operar** cuando no
hay pruebas de que la estrategia gane. Eso es una virtud, no un fallo.

---

## 2. Lo que puedes hacer hoy, sin configurar nada (5 minutos)

Esta es la parte segura. No toca dinero, ni cuentas, ni claves.

### Paso 1 — Abre una terminal

En Windows sirve **cualquiera** de estas tres: PowerShell, Símbolo del sistema
(CMD) o Git Bash. El comando que usaremos más abajo funciona en las tres.

La más fácil:

1. Pulsa la tecla **Windows**.
2. Escribe `PowerShell`.
3. Pulsa **Enter**.

Verás una ventana con texto. No pasa nada: es normal.

### Paso 2 — Entra a la carpeta del proyecto

Aquí es donde casi todo el mundo se equivoca: **no escribas la ruta a mano**. Un
solo espacio mal puesto y no funciona.

Usa el truco de arrastrar:

1. Escribe `cd ` (la palabra `cd` y **un espacio**). No pulses Enter todavía.
2. Abre el Explorador de archivos y busca la carpeta del proyecto
   (la que contiene el archivo `package.json`).
3. **Arrastra esa carpeta** y suéltala dentro de la ventana negra.
4. La ruta aparece escrita sola. Ahora sí, pulsa **Enter**.

Debe quedar algo parecido a esto (la ruta será la tuya, no esta):

```bash
cd "C:/Users/tu-usuario/Descargas/trading-agent"
```

Para comprobar que estás en el lugar correcto, escribe:

```bash
dir package.json
```

Si responde `package.json`, vas bien. Si dice `No such file or directory` (o
`no se puede encontrar la ruta`), estás en otra carpeta: repite el truco de
arrastrar.

> **¿No tienes la carpeta en tu computadora?** Descárgala primero:
>
> ```bash
> cd ~
> git clone https://github.com/MufLabs/trading-agent.git
> cd trading-agent
> ```

### Paso 3 — Enciende el modo demostración

Copia y pega:

```bash
npm run demo
```

Espera. **La primera vez puede tardar hasta un minuto** y la pantalla se queda
quieta en `Starting...`. No está colgado: está compilando. Cuando termine verás:

```
▲ Next.js 15.5.29
- Local: http://localhost:3000
✓ Ready in 52.9s
```

> **Importante:** no cierres esta ventana mientras uses la página. Si la cierras,
> la página deja de funcionar.

> **Si el comando anterior no existe** (`Missing script: demo`), tu copia del
> proyecto es antigua. Ejecuta `git pull` y vuelve a intentarlo.

> **Si aparece `SAFE_DELETE_BULK_CONFIRM_REQUIRED` y el programa se cierra:**
> es una protección del terminal de WorkBuddy que bloquea el borrado de archivos
> temporales, no un fallo del proyecto. Usa esta alternativa:
>
> ```bash
> npm run demo:build
> npm run demo:start
> ```
>
> Tarda más la primera vez, pero funciona igual.

### Paso 4 — Abre la página

En tu navegador, entra a:

```
http://localhost:3000
```

Verás una pantalla oscura con:

- un saldo de **$10.12** (dinero ficticio),
- una lista de **8 decisiones de ejemplo**,
- un gráfico de velas,
- un aviso que dice **DEMO DATA**,
- un recuadro nuevo arriba que dice **Demo sandbox**.

El botón rojo de “Kill switch” estará **desactivado**. Es correcto: en la demo no
hay ninguna cuenta que detener.

### Paso 4b — Prueba la demo con TU cifra

En el recuadro **Demo sandbox** verás un campo que dice *Starting equity (USD)*.
Ahí puedes escribir, por ejemplo, `1000` y pulsar **Apply capital**. También
puedes pulsar directamente los botones `$100`, `$1,000` o `$10,000`.

Verás que cambian al instante:

- el saldo y el buying power,
- el límite duro del 20%,
- las posiciones,
- las 8 decisiones del registro, **incluso el texto de los rechazos**.

Es totalmente seguro: sigue siendo dinero ficticio. No se conecta ningún broker,
base de datos ni IA. Las reglas (los 5 ETF permitidos, el máximo del 20% y el
mínimo de $1) **no cambian**. Si escribes un número menor a `$10.12` o mayor a
`$1,000,000`, la página vuelve al valor original.

Si quieres volver al inicio, pulsa **Reset**.

### Paso 5 — Apágalo cuando termines

Vuelve a la ventana negra y pulsa:

```
Ctrl + C
```

Eso detiene el programa. Puedes cerrar la ventana.

> **Si el puerto 3000 está ocupado** (`EADDRINUSE`), usa otro:
> `npm run demo -- --port 3001` y abre `http://localhost:3001`.

---

## 3. Qué significan las palabras que vas a ver

| Palabra | Qué es, en simple |
| --- | --- |
| **Paper trading** | Bolsa de mentira, con dinero de mentira |
| **Demo mode** | Modo escaparate: datos de ejemplo, sin cuentas reales |
| **Dry run** | El robot escribe lo que *haría*, pero no lo envía |
| **Kill switch** | Botón de emergencia: detiene todo y cierra posiciones |
| **Supabase** | Una base de datos en la nube donde se guarda el cuaderno |
| **Alpaca** | El “broker” de mentira que presta la cuenta de paper |
| **API key** | Una contraseña para que un programa use un servicio |
| **ETF** | Una canasta de acciones; aquí solo se permiten 5 |
| **R5** | La regla que exige que una operación pague sus propios costos |
| **Edge** | La ventaja real de una estrategia; hoy **no existe** |

---

## 4. Si quieres probar el modo “paper” de verdad (opcional)

Esto ya requiere cuentas y claves. **Hazlo solo si te sientes cómodo.**
No es necesario para ver el proyecto.

### Lo que necesitas

1. Una cuenta gratis en **Supabase** (base de datos).
2. Una cuenta **Alpaca Paper** (broker simulado).
3. Opcional: una clave de **OpenAI** o **NVIDIA** para que la IA piense.
4. Node.js instalado (versión 20 o superior).

### Paso 1 — Crea la base de datos

1. Entra a <https://supabase.com> y crea un proyecto.
2. Abre **SQL Editor**.
3. Pega y ejecuta, **en este orden**, los tres archivos:
   - `supabase/migrations/001_schema.sql`
   - `supabase/migrations/002_rls_realtime.sql`
   - `supabase/migrations/003_r5_cost_evidence.sql`
4. Opcional: pega y ejecuta `supabase/seed.sql` para tener historial de ejemplo.

### Paso 2 — Crea la cuenta de Alpaca Paper

1. Entra a <https://app.alpaca.markets/paper/dashboard/overview>.
2. Copia la **API Key** y la **Secret Key**.

> Son claves de una cuenta **falsa**. Aun así, no las compartas.

### Paso 3 — Crea tu archivo de claves

En tu terminal, **dentro de la carpeta del proyecto** (si la cerraste, repite el
Paso 2 de la sección 2):

```bash
cp .env.example .env.local
notepad .env.local
```

Se abrirá el Bloc de notas. Rellena **solo** estas líneas:

```
NEXT_PUBLIC_SUPABASE_URL=...
NEXT_PUBLIC_SUPABASE_ANON_KEY=...
SUPABASE_SERVICE_ROLE_KEY=...
ALPACA_API_KEY_ID=...
ALPACA_SECRET_KEY=...
AGENT_ADMIN_SECRET=una-contraseña-larga-que-inventes
CRON_SECRET=otra-contraseña-larga-que-inventes
AGENT_DRY_RUN=true
```

Guarda y cierra.

> **Nunca** subas `.env.local` a GitHub. Ya está protegido, pero no lo fuerces.

### Paso 4 — Enciende la app

```bash
npm run dev
```

> Si aparece el error `SAFE_DELETE_BULK_CONFIRM_REQUIRED`, usa `npm run build` y
> después `npm run start` (ver la nota de la sección 2).

Abre <http://localhost:3000>. Pega tu `AGENT_ADMIN_SECRET` en el campo de la
izquierda y pulsa **Run one cycle now**.

### Paso 5 — Interpreta el resultado

Es muy probable que veas algo como:

```
CANCELLED · RISK
R5: ... no measured expected edge was supplied ...
```

**Eso es correcto.** Significa: “no tengo pruebas de que esta operación gane
dinero, así que no la hago”. No es un error que debas “arreglar”.

---

## 4b. Por qué el sistema no opera: la puerta de calidad

Esta es la parte que más importa entender, y está pensada para alguien que
recién empieza. No hace falta saber de bolsa.

### La idea en una frase

Antes de permitir que una estrategia opere, el sistema le hace **cinco
preguntas**. Si falla una, no opera. Y “no opera” es una respuesta completa, no
un problema que haya que resolver.

### Las cinco preguntas, en palabras normales

| # | La pregunta |
| --- | --- |
| 1 | ¿Ganó dinero en la parte de la historia donde se construyó? |
| 2 | ¿Ganó dinero en la parte que **no** había visto? |
| 3 | ¿Empeoró mucho al pasar a la parte que no había visto? |
| 4 | ¿Cayó menos que simplemente comprar y mantener el ETF? |
| 5 | ¿Hizo al menos dos operaciones? (una sola es casualidad) |

La **pregunta 2** es la clave. La historia se parte en tres trozos por fecha:

- **entrenamiento** (60%) — donde se puede ajustar
- **validación** (20%) — donde se hacen las cinco preguntas
- **holdout** (20%) — sellado, se abre **una sola vez**, y solo si pasó las cinco

Ganar dinero en la parte que ya viste demuestra poco. Ganar dinero en la parte
que nunca viste es lo que significa algo.

### La pregunta 4, que es la que cambió

Antes decía: *“la estrategia no puede caer más de un 1,5% desde su punto más
alto”*. Suena razonable. **No lo era.**

Durante los 14 meses que se usan para evaluar, **comprar y mantener el ETF cayó
entre un 16% y un 23%**. Eso es normal en bolsa. Entonces la regla exigía que la
estrategia fuera **entre 10 y 15 veces más tranquila que el mercado en el que
opera**. Eso es imposible si solo compras el mismo ETF: tendrías que estar en
efectivo casi todo el tiempo, y entonces fallarías las preguntas 1 y 2.

Resultado: los cinco ETFs fallaban esa pregunta. No porque las estrategias
fueran malas, sino porque **la pregunta no tenía respuesta posible**.

Ahora la pregunta es una **comparación**:

> ¿Cayó la estrategia menos de la mitad de lo que cayó simplemente mantener el ETF?

Es la misma idea, pero significa lo mismo en días o en años, y responde a lo que
de verdad importa: *asumiste riesgo, ¿te pagaron por él?*

**Esto no fue aflojar la regla para que algo pasara.** Después del cambio, los
cinco ETFs **siguen fallando**. Si el cambio hubiera aprobado estrategias, se
habría rechazado.

### La búsqueda: 85 estrategias, no una

Antes se probaba **una** estrategia. Eso da una frase débil: *“probé esta regla
y no funcionó”*. Es una anécdota.

Ahora se prueban **85 combinaciones** (17 variantes × 5 ETFs) en tres estilos
distintos. La frase pasa a ser: *“busqué en 85 combinaciones y sobrevivieron 2”*.
Eso es un resultado de búsqueda, no una anécdota.

**El resultado, sin adornos:**

- 85 combinaciones probadas
- **2 pasaron** las cinco preguntas
- **Las dos perdieron contra no hacer nada** cuando por fin vieron el holdout

Esa última línea es lo más útil de todo el proyecto. Demuestra que la puerta es
un **filtro, no una promesa**. “Pasó” significa “todavía no está descartada”, no
“va a ganar dinero”. Un sistema que se hubiera detenido en “¡pasaron 2!” y
hubiera operado habría perdido dinero con las dos.

### El registro de ideas rechazadas

Cada estrategia bloqueada se escribe en `services/backtest/rejections.jsonl`,
con el motivo exacto y los números. Sirve para no repetir en silencio algo que
ya se sabe que falla.

Y `services/backtest/holdout_audit.jsonl` anota cada vez que se abrió el holdout.
El programa te avisa si ya se había abierto antes para ese ETF. No lo prohíbe
—repetir una corrida después de arreglar un error es legítimo— pero no deja que
una segunda mirada ocurra en silencio.

### Cómo verlo tú mismo

```bash
# la búsqueda completa (usa los datos ya descargados)
services/backtest/.venv/Scripts/python.exe services/backtest/run_grid.py --offline
```

Verás una tabla por ETF con cada candidato, su resultado, y `PASS` o `BLOCK`.
Al final, el total: cuántas se probaron, cuántas pasaron, y cuántas veces se
abrió el holdout.

### Tres filtros nuevos, y por qué van antes

El holdout es el único recurso que no se puede gastar dos veces. Por eso ahora
hay tres filtros que corren **antes** de abrirlo:

| # | Filtro | Pregunta | Qué lo hace fallar |
| --- | --- | --- | --- |
| 1 | La puerta | ¿Pasó los cinco umbrales? | cualquiera de los cinco |
| 2 | **Estabilidad** | ¿Sobrevive a un cambio pequeño de sus propios parámetros? | es un pico aislado, su familia pierde, o mejora fuera de muestra mientras sus vecinas empeoran |
| 3 | **Prueba de suerte** | ¿Se distingue del azar? | solo si la prueba tiene potencia suficiente y aun así no encuentra nada |

**El filtro 2 es el que demostró valer.** En la ronda anterior, dos candidatos
pasaron la puerta y se gastó el holdout en ellos: los dos perdieron contra
comprar y mantener (−10,43pp y −6,14pp). Ahora ese filtro los habría frenado
**antes** de gastar la única mirada, y de hecho los frenó: este round el holdout
no se abrió para nadie.

La idea es simple y conviene entenderla: si una regla funciona por algo real,
mover un poco los números no la destruye. Si solo funcionó porque esos números
exactos encajaban con ese trozo de historia, un paso al lado la rompe. Ese es
todo el test.

**El filtro 3 es honesto sobre su propia debilidad.** Con cinco operaciones no
tiene potencia: no puede distinguir suerte de habilidad. En ese caso el programa
lo dice (`UNDERPOWERED`) y **no** bloquea al candidato, porque "no puedo saberlo"
no es lo mismo que "falló". Solo una prueba con suficientes operaciones tiene
permiso de rechazar a alguien.

### La parada automática

Hasta ahora el botón rojo era manual: alguien tenía que darse cuenta y pulsarlo.
Eso no sirve si el robot corre solo de madrugada.

Ahora, **si la cuenta cae un 10% desde su punto más alto, el robot se detiene
solo**. Tres detalles importantes:

- **Deja de comprar, no vende.** Vender en el peor momento es exactamente lo que
  no quieres hacer: consolidarías la pérdida en el fondo.
- **No se reinicia solo.** Tienes que mirar qué pasó y pulsar `Resume agent`.
- **Si no puede medir la caída, también se detiene.** "No pude medir el riesgo"
  nunca debe leerse como "no hubo riesgo".

Lo verás en el registro como `stage=DRAWDOWN`.

### Las etiquetas: ¿a quién hay que arreglar?

Cada fila del registro lleva ahora una etiqueta pequeña que responde a la
pregunta útil cuando algo no gana:

| Etiqueta | Quién tiene la culpa | ¿Hay algo que arreglar? |
| --- | --- | --- |
| `model` | La IA pidió algo prohibido | Sí: la decisión |
| `conditions` | El mercado o la cuenta dijeron que no | No: esperar es lo correcto |
| `execution` | La orden no se completó | Sí: infraestructura |
| `expected` | Salió como estaba diseñado | No: la estrategia es la duda |
| `no decision` | La IA dijo HOLD | No pasó nada |
| `unclassified` | No encaja en nada | Sí: falta instrumentación |

`unclassified` está ahí a propósito. Sería fácil forzar cada fila en una de las
cuatro categorías reales, y sería mentira. Una etiqueta equivocada te manda a
arreglar lo que no está roto.

### La escalera

`docs/ESCALERA_PAPEL_A_REAL.md` lista los pasos entre "una idea" y "dinero real",
cada uno con condiciones que se pueden comprobar en los archivos que el proyecto
ya genera.

**Estamos en el peldaño 0.** Nada ha pasado, no hay ventaja medida, y la puerta
de costes rechaza cada orden. Eso no es un fallo: es el sistema funcionando.

---

## 5. Las cinco cosas que NO debes hacer

- ❌ **No pongas dinero real.** El proyecto es paper-only. No hay ninguna opción
  para dinero real, y así debe quedarse.
- ❌ **No inventes un “edge”.** Si rellenas `AGENT_EXPECTED_EDGE_PCT` con un número
  al azar, desactivas la única protección que impide operar sin pruebas.
- ❌ **No compartas** `.env.local` ni `services/tauric/.env`. Contienen contraseñas.
- ❌ **No subas claves a GitHub**, ni en un archivo, ni en un issue, ni en un commit.
- ❌ **No borres** `node_modules/`, `.next/` ni `.workbuddy-ai/` si no sabes
  reinstalarlos. Ocupan espacio, pero no estorban.

---

## 6. Si algo sale mal

| Lo que ves | Qué significa | Qué hacer |
| --- | --- | --- |
| `Supabase is not configured` | No hay base de datos conectada | Usa `DEMO_MODE=true` o rellena `.env.local` |
| `SECRET_NOT_CONFIGURED` | Falta la contraseña de administrador | Rellena `AGENT_ADMIN_SECRET` y `CRON_SECRET` |
| `CANCELLED / RISK` | La regla R5 rechazó la operación | Es normal sin un edge medido |
| `CANCELLED / HALTED` | El kill switch está activo | Pulsa “Resume agent” |
| `EADDRINUSE` | El puerto 3000 está ocupado | `npm run demo -- --port 3001` |
| `npm: command not found` | Node.js no está instalado | Instala Node.js 20+ |
| `DEMO_MODE=true is not recognized` | Usaste el comando antiguo en PowerShell o CMD | Usa `npm run demo` |
| `Missing script: demo` | Tu copia del proyecto es antigua | `git pull` y reintenta |
| `SAFE_DELETE_BULK_CONFIRM_REQUIRED` | Protección del terminal de WorkBuddy | `npm run demo:build` y luego `npm run demo:start` |
| Se queda en `Starting...` | Está compilando | Espera hasta 1 minuto, no lo cierres |
| `No such file or directory` al hacer `cd` | La ruta está mal escrita | Repite el truco de arrastrar la carpeta |
| La página está en blanco | El servidor no arrancó | Mira la terminal; suele faltar un paso |

---

## 7. Qué haría yo en tu lugar

1. ✅ **Hoy:** abre el modo demo y mira la pantalla. No configures nada más.
2. ✅ **Esta semana:** lee el README y el `docs/USER_MANUAL.md` por encima.
3. ⚠️ **No intentes venderlo como “bot que gana dinero”.** No lo es, y el propio
   sistema lo demuestra.
4. 🔶 **Si quieres un producto**, el camino es el que dice la auditoría: demo
   pública, informe honesto y 3 personas interesadas. No más código de trading.
5. 🔶 **Si quieres ingresos rápidos**, el activo vendible es la **auditoría de
   agentes de trading**, no el bot.

---

## 8. Dónde está cada cosa

| Carpeta / archivo | Qué es |
| --- | --- |
| `README.md` | La presentación del proyecto |
| `docs/USER_MANUAL.md` | El manual largo, en inglés |
| `docs/TECHNICAL_REFERENCE.md` | El manual técnico, en inglés |
| `src/` | El código de la aplicación |
| `services/backtest/` | El test honesto de la estrategia |
| `supabase/migrations/` | Las tablas de la base de datos |
| `.env.local` | Tus claves privadas (nunca compartir) |
| `.workbuddy-ai/` | Memoria y documentos internos (no se publica) |

---

**Resumen en una frase:** empieza con `npm run demo`, espera a ver `✓ Ready`,
mira la pantalla, y no toques claves ni dinero real hasta entender qué significa
cada botón. El sistema está diseñado para no hacer nada peligroso por su cuenta.
