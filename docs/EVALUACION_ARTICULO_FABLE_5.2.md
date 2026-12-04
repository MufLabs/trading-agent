# Evaluación del artículo "How to build a self-improving trading terminal with Claude Fable 5.2"

**Fuente:** https://x.com/ludoonchart/article/2120258414542573669
**Autor:** @ludoonchart · 10 nov 2026 · ~15 min de lectura
**Evaluado:** 4 dic 2026
**Contra qué se evaluó:** este repositorio, estado `5fb47af` + cambios sin confirmar

---

## Resumen en una frase

El artículo describe, paso a paso y con prompts, **casi exactamente lo que este repositorio ya
construyó** — misma partición temporal, mismo umbral de comisiones, misma puerta de calidad con
los mismos números — y su propio resultado (0 de 18 candidatos aprobados) es el mismo que el
nuestro. Eso valida el diseño y a la vez lo convierte en conocimiento público. Pero contiene un
error que, copiado sin pensar, deja nuestra puerta **imposible de pasar por construcción**.

---

## 1. Verificación de lo que afirma el artículo

El artículo no es inventado. Cada enlace y cada número que se pudo comprobar, se comprobó.

| Afirmación | Verificación | Resultado |
| --- | --- | --- |
| Kronos — 47,5k estrellas, MIT | API de GitHub | 48.468 estrellas, **MIT** ✓ |
| dspy — 39k, Stanford | API de GitHub | 39.371 estrellas, **MIT** ✓ |
| mem0 — 68,7k | API de GitHub | 70.059 estrellas, **Apache-2.0** ✓ |
| RD-Agent — 15,3k, Microsoft | API de GitHub | 15.614 estrellas, **MIT** ✓ |
| gs-quant — 14k, Apache-2.0 | API de GitHub | 14.582 estrellas, **Apache-2.0** ✓ |
| magic-trace — 6,4k, MIT | API de GitHub | 6.472 estrellas, **MIT** ✓ |
| daily_stock_analysis — 69,4k | API de GitHub | 75.947 estrellas, **MIT** ✓ |
| Fable 5.2 salió el 9 nov 2026 | Búsqueda web | Confirmado. ~30% más rápido que 5.1, clasificadores de seguridad ✓ |
| "250.000 estrellas entre los siete" | Suma real | 280.513 — la cifra se quedó corta ✓ |

**Sobre licencias, que aquí importa:** las siete son MIT o Apache-2.0. Ninguna tiene *Commons
Clause*. Esto es relevante porque en este proyecto ya se descartó `vectorbt` precisamente por su
Commons Clause. **Ninguno de estos siete repos presenta ese problema.**

---

## 2. Lo que ya tenemos, y coincide

Comparación línea por línea entre lo que el artículo propone y lo que ya está en el repositorio.

| Pieza del artículo | Estado en este repo | ¿Mejor, igual o peor? |
| --- | --- | --- |
| Partición 60/20/20 por tiempo | `split.py`, mismas proporciones | **Igual** |
| Ventana de test bloqueada | `split.py::Holdout` — lanza `HoldoutAlreadyUsedError` al segundo acceso | **Mejor**: el artículo lo pide por convención ("no la abras"), nosotros lo hacemos imposible en código |
| Sin look-ahead: señal en `t`, ejecución en `t+1` | Implementado + tests de mutación que plantan una fuga a propósito para probar que se detecta | **Mejor**: ellos piden un test, nosotros tenemos el test y su mutación |
| Comisiones 2 pb por lado desde el primer backtest | `cost_model.py`, compartido con la puerta R5 en vivo | **Mejor**: el artículo pide 2 pb fijos; nosotros modelamos comisión, medio spread, deslizamiento, SEC 31, CAT y redondeo de tick |
| Puerta con 4 comprobaciones | `signal_quality.py` con las mismas 5 (partimos "retorno > 0" en dos) | **Igual en umbrales, mejor en diagnóstico** |
| Umbral de brecha ≤ 2 pp | `MAX_TRAIN_VALIDATION_GAP = 0.02` | **Idéntico** |
| Umbral de caída ≤ 1,5% | `MAX_VALIDATION_DRAWDOWN = 0.015` | **Idéntico** — y aquí está el problema (ver §4) |
| Mínimo 2 operaciones en validación | `MIN_VALIDATION_TRADES = 2` | **Idéntico** |
| "No aflojes umbrales para aprobar más" | Documentado en `RESULTS.md` | **Igual** |
| Kill switch que el código de estrategia no puede sobrescribir | Módulo separado, leído 3× por ciclo, falla cerrado | **Igual** |
| Solo papel, sin órdenes reales | `AGENT_DRY_RUN` + adaptador Alpaca paper | **Igual** |
| Panel con gráfico, ventanas marcadas, veredictos y motivos | Dashboard con velas, banda de holdout, marcadores y pie honesto | **Igual** |
| Resultado: nada pasa la puerta | 5 de 5 ETFs fallan | **Igual** |

**Conclusión de esta sección:** no hay nada que copiar en el núcleo. El diseño que este
repositorio ya tiene es el mismo al que llegó un practicante independiente, y en tres puntos
(holdout forzado en código, tests de mutación, modelo de costes real) el nuestro es más estricto.

---

## 3. Lo que el artículo tiene y nosotros no

Cuatro piezas reales. Ordenadas por lo que cuestan y lo que aportan.

| Pieza | Qué es | Coste para nosotros | ¿Vale la pena? |
| --- | --- | --- | --- |
| **Búsqueda sobre una rejilla de candidatos** | Probar 18 estrategias/parámetros, no una | **Casi cero** — pandas puro, sin LLM, sin red | **Sí, primero.** Es el hueco más grande |
| **Walk-forward** | Ajustar en una ventana, probar en la siguiente, avanzar | Bajo — reutiliza `split.py` | **Sí, segundo** |
| **Memoria de ideas rechazadas** (mem0) | Guardar cada candidato bloqueado con su motivo | Medio — mem0 pide proveedor de embeddings | **Sí, pero sin mem0**: un JSON basta |
| **Auto-mejora del prompt** (dspy) | Reescribir el prompt que propone estrategias | **Alto** — muchas llamadas al modelo, coste real | **No ahora** |
| **Kronos** (modelo de velas) | Pronosticar las siguientes velas | Medio — descarga de modelo, inferencia | **No ahora**, pero es lo único que añade una fuente de señal nueva |

### Por qué la rejilla es el hueco más grande

Hoy `run_backtest.py` acepta `--fast 20 --slow 60`: **un candidato por corrida**. Eso hace que la
puerta sea un *aprobado/suspendido* sobre una sola hipótesis.

El artículo prueba 18. Con una rejilla, la puerta pasa a ser un **filtro**, y aparece la métrica
más honesta de todas: *"de N ideas, sobrevivieron 0"*. Eso no es lo mismo que *"probé una idea y
no funcionó"*. La primera afirma que buscaste; la segunda, que miraste una vez.

Además expone el problema de comparaciones múltiples: si pruebas 18 cosas, alguna parecerá buena
por azar. Con una sola corrida ese riesgo es invisible.

### Por qué NO adoptar mem0 ni dspy ahora

- **Coste.** dspy corre el prompt de propuesta muchas veces. El artículo mismo pone un tope de 20
  intentos y avisa de que es el paso más caro. Sin ingresos, eso no se justifica.
- **Resuelven un problema que no tenemos.** Ambos sirven para *generar mejores ideas*. Nuestro
  problema no es falta de ideas: es que ninguna tiene ventaja y no hay capital.
- **Añaden superficie de fallo.** mem0 necesita un proveedor de embeddings; dspy necesita un
  modelo. Los dos introducen dependencias externas en un sistema que hoy funciona sin red.

Lo que **sí** vale de mem0 es la idea, no la librería: un registro de candidatos rechazados con
el motivo exacto y los números. Eso es un archivo JSON y unas 40 líneas. Da el mismo beneficio
—que la ronda 2 no repita la ronda 1— sin dependencias ni coste.

---

## 4. El hallazgo crítico: el umbral de 1,5% no es transferible

Esta es la parte de la evaluación que cambia algo.

### El artículo lo calibró para velas de 5 minutos de cripto

Su corrida usa **560 velas de 5 minutos de ETH/USD**, es decir unos **2,3 días**. Sobre dos días,
una caída máxima del 1,5% es una exigencia dura pero concebible para una estrategia que entra y
sale rápido.

### Nosotros lo aplicamos a velas diarias de ETFs durante 14 meses

Nuestra ventana de validación es **2024-07-09 → 2025-09-18**, 301 velas diarias. Sobre ese
periodo, esto es lo que rinde el umbral:

| ETF | Caída de comprar-y-mantener | Caída de la estrategia | Cuántas veces más segura que el mercado habría que ser para pasar |
| --- | --- | --- | --- |
| DIA | 15,95% | 13,40% | **10,6×** |
| QQQ | 22,77% | 12,32% | **15,2×** |
| SCHD | 16,12% | 14,20% | **10,7×** |
| SPY | 18,76% | 9,70% | **12,5×** |
| VOO | 18,69% | 9,72% | **12,5×** |

**Lectura:** exigir ≤ 1,5% de caída a una estrategia *long-only* que opera el mismo ETF obliga a
que sea entre **10,6 y 15,2 veces más segura que simplemente mantenerlo**. La única forma de
lograrlo es estar en efectivo casi todo el tiempo — y entonces fallan los umbrales de retorno o el
de número de operaciones.

**Por eso `validation_drawdown` falla en los 5 de 5 ETFs.** No es que la estrategia sea
desastrosa. Es que el umbral es inalcanzable en esta resolución temporal.

### Por qué esto no es "aflojar la puerta"

El artículo advierte, con razón: *"No aflojes ningún umbral para conseguir más aprobados"*. Si
nosotros cambiáramos 1,5% por 12% para que algo pase, estaríamos haciendo exactamente lo que
advierte, y la puerta perdería su único valor.

Lo que propongo es distinto: **sustituir un umbral absoluto por uno relativo que signifique lo
mismo en cualquier resolución temporal.** Por ejemplo:

> la caída máxima de la estrategia no puede superar el 50% de la caída de comprar-y-mantener en
> la misma ventana.

Eso se lee igual en velas de 5 minutos y en velas diarias, se lee igual en cripto y en ETFs, y no
depende de un número elegido a ojo. Y es **más estricto** en su intención: no pregunta "¿cayó poco
en términos absolutos?", pregunta "¿el riesgo que asumiste estuvo compensado?".

Nuestros datos ya muestran que la estrategia está en 0,52×–0,88× del mercado. Con el umbral
relativo al 50%, **los cinco ETFs seguirían fallando**:

| ETF | Caída relativa | Veredicto con umbral 50% |
| --- | --- | --- |
| DIA | 0,84× | FALLA |
| QQQ | 0,54× | FALLA |
| SCHD | 0,88× | FALLA |
| SPY | 0,52× | FALLA |
| VOO | 0,52× | FALLA |

Esto es lo más importante de toda esta sección: **el cambio no aprueba nada.** Sigue siendo 0 de 5.
Por eso no es "aflojar la puerta" — es corregir una unidad de medida equivocada sin mover el
resultado. Si el umbral relativo hubiera aprobado estrategias, sería sospechoso y habría que
rechazarlo. No lo hace.

Y el diagnóstico cambia de sentido, que es el verdadero beneficio. Hoy decimos "falló la caída"
sin poder interpretarlo. Con el umbral relativo diríamos: *"la estrategia asumió entre el 52% y el
88% de la caída del mercado y no dio el retorno del mercado"* — que es una frase con significado
económico, no un número contra una constante arbitraria.

**Decisión pendiente suya.** No cambié el umbral. Cambiarlo mueve resultados y es una decisión
metodológica, no un arreglo técnico.

---

## 5. Lo que el artículo hace bien y conviene adoptar como práctica

1. **"Cada afirmación de rendimiento debe venir de un script que corriste. Imprime los números."**
   Ya lo hacemos, pero conviene escribirlo como regla explícita del proyecto.

2. **Pedir al agente que revise su propio código buscando fugas de futuro.** Nosotros tenemos
   tests de mutación, que es más fuerte que pedir una revisión. Buen recordatorio de por qué.

3. **Listar cada lugar donde se toca la ventana de test. La respuesta debe ser "ninguno".**
   Nosotros podemos responder esto con `holdout_audit`. Vale la pena hacerlo visible en el
   dashboard.

4. **Subir comisiones y deslizamiento hasta que solo sobrevivan estrategias que aún se vean
   decentes.** Nuestro modelo de costes ya es más detallado que sus 2 pb fijos.

5. **No leer un backtest en verde como prueba. Es una hipótesis.** Es exactamente el
   posicionamiento de este proyecto.

---

## 6. Lo que NO hay que copiar

| Práctica del artículo | Por qué no |
| --- | --- |
| Copiar el umbral de 1,5% a otra resolución temporal | Es un error de categoría (ver §4). Fue calibrado para 2,3 días de velas de 5 min |
| Adoptar dspy + mem0 para "auto-mejora" | Coste real por corrida, dependencias externas, y resuelve un problema que no tenemos |
| Presentar el terminal como producto para operar | Su propia corrida aprobó 0 de 18. El artículo es honesto al respecto, pero el marco sigue siendo "construye un terminal para operar" |
| Confiar en que "más estrellas de GitHub" implica calidad | Las estrellas no dicen nada sobre si la estrategia tiene ventaja. Ninguna de las siete la tiene por sí sola |
| Usar Kronos como fuente de señal sin pasar por la puerta | El propio artículo lo dice: "un pronóstico es una hipótesis como cualquier otra, la puerta decide". Correcto — pero añade un modelo de ML al sistema, con su propio riesgo de sobreajuste |

---

## 7. Recomendación priorizada

### Hacer ahora (coste casi cero, sin LLM, sin red)

1. **Rejilla de candidatos.** Evaluar ~20 combinaciones (SMA, EMA, z-score) contra los 5 ETFs y
   reportar *"de 100 combinaciones, 0 pasaron"*. Cambia la frase que podemos decir de "probé una
   idea" a "busqué y no hay nada". Es la diferencia entre una anécdota y un resultado.

2. **Registro de rechazos en JSON.** Un archivo con cada candidato bloqueado, el chequeo que
   falló y sus números. Es la idea de mem0 sin mem0. Gratis, y es el artefacto que se puede
   enseñar.

### Hacer después (coste bajo)

3. **Umbral de caída relativo** al de comprar-y-mantener, y volver a correr todo. Decisión suya
   (§4).

4. **Walk-forward**: ajustar en una ventana, probar en la siguiente, avanzar. Reutiliza
   `split.py`. Es la defensa más fuerte contra el sobreajuste que tenemos pendiente.

### No hacer

5. **dspy, mem0, Kronos.** Ninguno resuelve el problema actual, y los tres añaden coste o
   dependencias. Reevaluar solo si (a) aparece una fuente de señal con ventaja, o (b) hay ingresos
   que paguen las corridas.

---

## 8. La lectura estratégica, sin adornos

El artículo es la versión viral y pública de la arquitectura de este repositorio. Eso tiene dos
consecuencias opuestas y hay que sostener las dos a la vez:

**Buena:** confirma que el diseño no es excéntrico. Un practicante independiente, sin conocernos,
llegó a la misma partición, las mismas comisiones y la misma puerta. Si nos hubiéramos equivocado
en el método, no coincidiría.

**Incómoda:** la puerta de calidad ya no es un diferenciador. Está en un artículo público con
prompts listos para copiar. Cualquiera puede tenerla en una tarde.

Pero el artículo, al mismo tiempo, **prueba nuestro argumento**: su terminal aprobó 0 de 18
candidatos y no operó nada. El producto que describe no opera. Lo único que funcionó en su corrida
fue la puerta — el mismo artefacto que nosotros decimos que es el producto.

La diferencia de posicionamiento, entonces, no está en tener la puerta. Está en qué se hace con
ella. El artículo la usa como paso hacia un terminal que opere. Nosotros la usamos para decir, con
números, que **no hay ventaja que operar** — y ese es el resultado que ambos obtuvimos.

Si el producto se vende, se vende por eso: no por prometer rendimiento, sino por ser la herramienta
que le dice que no. El artículo, sin proponérselo, es la mejor demostración pública de que esa
herramienta hace falta.

---

## Anexo: enlaces verificados

- https://github.com/shiyu-coder/Kronos — MIT
- https://github.com/stanfordnlp/dspy — MIT
- https://github.com/mem0ai/mem0 — Apache-2.0
- https://github.com/microsoft/RD-Agent — MIT
- https://github.com/goldmansachs/gs-quant — Apache-2.0
- https://github.com/janestreet/magic-trace — MIT
- https://github.com/ZhuLinsen/daily_stock_analysis — MIT
