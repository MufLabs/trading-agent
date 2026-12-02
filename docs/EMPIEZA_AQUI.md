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
- un aviso que dice **DEMO DATA**.

El botón rojo de “Kill switch” estará **desactivado**. Es correcto: en la demo no
hay ninguna cuenta que detener.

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
