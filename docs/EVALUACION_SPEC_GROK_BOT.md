# Evaluación: "Grok Bot — One-Person AI Hedge Fund / Market Structure Edition, Vol. 02"

**Fuente:** 4 capturas de un documento de especificación operativa (28 secciones)
**Evaluado:** 4 dic 2026
**Contra qué se evaluó:** este repositorio, estado `ef66792`

---

## Resumen

Es un documento serio y bien pensado: describe cómo operar un *desk* de trading
con disciplina real — cinco roles de agente, puertas de aceptación de
investigación, escalera de papel a real, límites duros de riesgo y un diario de
investigación trazable. No es humo.

Pero está escrito para **otra cosa que la nuestra**: un fondo de cobertura de una
persona operando perpetuos y spot de cripto, en velas de 1 a 15 minutos, con
shorting, apalancamiento, operaciones emparejadas, múltiples venues y profundidad
de libro. Nosotros operamos **cinco ETFs, solo al alza, sin apalancamiento, en
velas diarias, con $10**.

Aun así, hay **seis ideas que sí aplican** y una de ellas, aplicada a nuestros
datos de hoy, habría **predicho el fracaso de las dos únicas estrategias que
pasaron la puerta**. Esa es la parte importante de este documento.

---

## 1. Qué asume el documento que nosotros no tenemos

La mayor parte del texto es inaplicable por restricciones que elegimos
deliberadamente. No son carencias: son las reglas R1–R5.

| El documento asume | Nosotros tenemos | Por qué no se puede copiar |
| --- | --- | --- |
| Perpetuos, spot, funding, basis | 5 ETFs long-only | R1: universo fijo; R4: no shorting |
| Velas de 1m / 5m / 15m / 1h | Velas diarias | No hay datos intradía ni infraestructura |
| Apalancamiento hasta 2× | Prohibido | R2: 20% del buying power |
| Operaciones emparejadas y cobertura | Prohibido | No hay segunda pata que cubrir |
| Libro de órdenes, profundidad, secuencia | Sin acceso | El bróker solo da precio de ejecución |
| Múltiples venues, settlement, multiplicadores | Un solo bróker | No hay arbitraje entre venues |
| "Desk equity" con heat cap del 3% | $10 de cuenta | 3% de $10 son $0.30, bajo el mínimo de $1 |
| Sesiones, zonas horarias, overnight | Velas diarias | El cron corre cada 15 min, sin lógica de sesión |
| Sleeves con fill ratio y adverse selection | ~1 operación al mes | Métricas de alta frecuencia sin datos que las alimenten |

**Conclusión de esta sección:** copiar el andamiaje operativo de este documento
añadiría complejidad muy por encima del valor. Un sistema de $10 no necesita un
calendario de mantenimiento de venues.

---

## 2. Lo que ya tenemos, y coincide

Vale la pena notar cuánto de este documento ya está implementado. Es una
validación independiente del diseño.

| El documento pide | Nuestro estado | ¿Mejor, igual o peor? |
| --- | --- | --- |
| Congelar umbrales antes de abrir el holdout | `split.py::Holdout` lanza al segundo acceso | **Mejor**: ellos lo piden, nosotros lo hacemos imposible |
| Rastrear señales a la información disponible entonces | 3 ataques de look-ahead + test de mutación | **Mejor**: tenemos la prueba, no solo la regla |
| Aplicar comisiones, spread y costes realistas | `cost_model.py` con paridad 1:1 con producción | **Mejor**: ellos piden "fees actual tier"; nosotros modelamos spread, slippage, SEC 31, CAT y redondeo de tick |
| Registrar todos los intentos, incluidos los fallidos | 85 candidatos en `grid_result.json`, 83 en `rejections.jsonl` | **Igual** |
| Mantener una lista de ideas rechazadas con fechas y motivos | `rejections.jsonl` | **Igual** (lo construimos ayer) |
| Solo papel, sin dinero real | `AGENT_DRY_RUN` + Alpaca paper hardcodeado | **Igual** |
| Kill switch y halt | Módulo separado, leído 3× por ciclo | **Igual** |
| Notas de incidente con motivo | `rejection_reasons` en cada decisión | **Parcial**: falta clasificar la pérdida |
| Fixtures de replay deterministas | `backtest_result.json` por ETF | **Igual** |

---

## 3. El hallazgo: la prueba de estabilidad habría bloqueado nuestros dos supervivientes

La sección 15 del documento propone ocho pruebas de aceptación. La número 4 es:

> **Stability** — vary thresholds and test adjacent instruments →
> **No isolated parameter spike**

Es decir: si una configuración funciona y sus vecinas inmediatas no, no
encontraste una estrategia. Encontraste un accidente de calibración.

Apliqué esa prueba a nuestros resultados de hoy, con los datos que ya tenemos en
`grid_result.json`. No hizo falta nada nuevo.

### QQQ — superviviente: SMA(10,50)

| Candidato | Retorno validación | Brecha train−val | Veredicto |
| --- | --- | --- | --- |
| **SMA(10,50)** | **+24,72%** | **−1,76pp** | **PASÓ** |
| SMA(20,60) | +16,43% | +4,45pp | bloqueado |
| SMA(50,200) | +12,28% | +54,95pp | bloqueado |
| SMA(20,100) | +10,57% | +37,07pp | bloqueado |

### DIA — superviviente: EMA(9,21)

| Candidato | Retorno validación | Brecha train−val | Veredicto |
| --- | --- | --- | --- |
| **EMA(9,21)** | **+14,04%** | **−0,86pp** | **PASÓ** |
| EMA(12,26) | +11,70% | +5,57pp | bloqueado |
| EMA(26,60) | +9,83% | +5,28pp | bloqueado |
| EMA(20,50) | +8,26% | −2,08pp | bloqueado |

### Qué muestran esas tablas

Dos patrones, ambos sospechosos:

1. **El superviviente es el mejor de su familia por un margen grande.** En QQQ
   supera a su vecina inmediata por 8,3 puntos; en DIA por 2,3. Si el mecanismo
   fuera real, mover el umbral un poco no debería destruirlo.

2. **La brecha es atípica justo en el superviviente.** En QQQ, el superviviente
   tiene brecha **−1,76pp** (validación *mejor* que entrenamiento) y sus tres
   vecinas tienen brecha **positiva** (+4,45, +54,95, +37,07). En DIA el
   superviviente tiene **−0,86pp**; dos de sus tres vecinas son positivas
   (+5,57, +5,28) y la tercera (−2,08) falló por caída, no por brecha. Una
   validación mejor que el entrenamiento, siendo el máximo de su familia, es la
   firma de la suerte más que la de un mecanismo.

Esto es exactamente un **pico aislado de parámetro**. La prueba de estabilidad lo
habría marcado como no fiable — y de hecho **ambas perdieron contra comprar y
mantener en el holdout** (−10,43pp y −6,14pp).

**Conclusión honesta:** con solo 4 puntos por familia, esto es evidencia
sugerente, no prueba estadística. Pero apunta en la misma dirección que el
holdout, y llega **antes** de gastar la única lectura del holdout. Eso es
precisamente lo que una puerta de calidad debería hacer: avisar antes, no
después.

---

## 4. Lo que sí vale la pena implementar

Ordenado por valor sobre coste, con nuestro sistema en mente.

### Prioridad 1 — Prueba de estabilidad de vecindad

**Qué es:** para cada candidato que pasa, comprobar que sus vecinos de parámetro
también rinden bien. Si el superviviente es un pico aislado, bloquearlo.

**Coste:** casi cero. Los datos ya están en `grid_result.json`; es una función
pura de ~40 líneas.

**Valor:** alto. Habría bloqueado los dos únicos candidatos que pasaron, ambos
perdedores después. Convierte una puerta que aprueba 2 de 85 en una que aprueba 0
de 85 **por una razón que se puede explicar**, no por un umbral arbitrario.

**Diseño propuesto:** un candidato pasa la estabilidad si al menos uno de sus
vecinos inmediatos de parámetro alcanza, digamos, el 60% de su retorno de
validación. Se evalúa solo cuando la familia tiene una rejilla densa (z-score
3×3 sí; SMA con 4 puntos dispersos, no). Donde no hay vecinos, se reporta
"no evaluable" — nunca "pasó por defecto".

### Prioridad 2 — Prueba de suerte (línea base aleatoria)

**Qué es:** la sección 15, prueba 6: *"use matched random times and identical
exits → improves net expectancy"*. Comparar la estrategia contra entradas
aleatorias con el mismo número de operaciones, la misma exposición y las mismas
salidas.

**Coste:** bajo. Pandas puro, sin red, sin modelo. Unas 60 líneas.

**Valor:** alto. **Hoy no podemos responder "¿esto es distinto del azar?"**.
Tenemos cinco comprobaciones y ninguna mide eso. Si una estrategia con 5
operaciones no supera a 1.000 entradas aleatorias con las mismas reglas de
salida, no hay nada que medir.

**Diseño propuesto:** generar N=1000 réplicas con fechas de entrada aleatorias,
misma duración de posición, mismos costes. Reportar el percentil del retorno real.
Si está por debajo del percentil 95, se declara indistinguible del azar.

### Prioridad 3 — Presupuesto de búsqueda explícito

**Qué es:** la sección 15 dice *"Register at most [40] variants per sleeve per
night. Failed runs stay in the trial count."*

**Nuestro estado:** probamos 17 variantes por ETF (dentro del límite de 40) pero
**85 en total**, y el problema de comparaciones múltiples crece con el total, no
con el de una sola celda.

**Coste:** casi cero — ya contamos las variantes. Solo falta **declarar el
presupuesto antes de mirar** y ajustar el umbral de la brecha por el número de
intentos.

**Valor:** medio-alto. Es la diferencia entre "2 de 85 pasaron" y "2 de 85 pasaron,
y con 85 intentos parte de eso puede ser azar". La segunda frase es la honesta.
No puedo decir cuántos se esperaban por azar sin calcular la tasa de falsos
positivos de la puerta, y eso es precisamente lo que la prioridad 2 mediría.

### Prioridad 4 — Halt automático por caída

**Qué es:** la sección 26: *"halt at [10%] peak drawdown, retain protection and
request review"*.

**Nuestro estado:** tenemos kill switch **manual**. No hay parada automática por
caída. Si la cuenta cae, nada la detiene sola.

**Coste:** bajo, pero requiere cuidado: hay que persistir el pico de equity y
comprobarlo en el ciclo.

**Valor:** medio. Con $10 y un tope del 20% por operación, la caída máxima
realista es pequeña. Pero el principio —"el sistema se detiene solo, no solo
cuando alguien mira"— es correcto y encaja con el diseño fail-closed.

**Advertencia:** un halt por caída mal calibrado se dispara en un mercado normal
y deja el sistema congelado sin motivo. Hay que definir el umbral sobre datos, no
a ojo.

### Prioridad 5 — Clasificación de pérdidas

**Qué es:** la sección 23: cuatro clases — **Expected** (las reglas se siguieron),
**Execution** (cotización tardía, spread excesivo), **Conditions** (el mercado
cambió de régimen) y **Model** (la pérdida excede la cola validada).

**Coste:** bajo. Es una etiqueta en el registro de operaciones y una regla simple.

**Valor:** medio. Hoy sabemos *por qué se rechazó* una orden; no sabemos *por qué
se perdió* una que sí se ejecutó. La distinción importa: una pérdida "Expected"
es el costo de hacer negocios; una "Model" invalida la hipótesis.

### Prioridad 6 — Escalera de papel a real, con condiciones escritas

**Qué es:** la sección 18: papel → piloto 20% → limitado 50% → planeado 100%, con
condiciones numéricas para subir y **rollback de un nivel** ante drift.

**Coste:** cero código. Es documentación y disciplina.

**Valor:** medio, y sobre todo **de producto**. Hoy el sistema tiene dos estados
(`dry run` y `live paper`). Una escalera con condiciones explícitas —"30 episodios
reconciliados y aprobación escrita"— es exactamente el artefacto que hace creíble
un producto de evaluación de estrategias. Se puede documentar sin construir nada.

---

## 5. Lo que NO hay que copiar

| Del documento | Por qué no |
| --- | --- |
| Las cinco estrategias de estructura de mercado (Range Trap, VWAP Reclaim, Basis Clip, Pair Spread, Flush Recovery) | Todas requieren perpetuos, funding, libro de órdenes o velas de 1–15 min. Ninguna es expresable con velas diarias de un ETF long-only |
| Cobertura, operaciones emparejadas, delta residual | No hay segunda pata. R4 prohíbe vender lo que no se tiene |
| Horario operativo por minuto y hora | El sistema decide una vez al día, con datos diarios |
| Fill ratio, adverse selection, coste excedido por sleeve | Métricas de alta frecuencia. Con ~1 operación al mes no tienen muestra |
| Multiplicadores de contrato, settlement, calendario de venues | Un solo bróker, acciones al contado |
| Apalancamiento 2×, prohibición de martingala | Ya prohibido por R2, y por diseño |
| Estructura de directorios del desk (sección 27) | Sobredimensionado. Pero un `runbook.md` y un `rules.md` sí son baratos y útiles |
| Presupuesto de "heat" del 3% de equity | 3% de $10 son $0.30, por debajo del mínimo de operación de $1 |

---

## 6. Recomendación

**Implementar ahora, en este orden:**

1. **Estabilidad de vecindad** — coste casi cero, y ya sabemos que habría
   bloqueado los dos candidatos que fallaron después.
2. **Prueba de suerte con entradas aleatorias** — responde la pregunta que hoy no
   podemos responder.

**Implementar después:**

3. Presupuesto de búsqueda declarado antes de mirar.
4. Clasificación de pérdidas en el registro.

**Solo documentar, sin código:**

5. Escalera de papel a real con condiciones numéricas.
6. `runbook.md` y `rules.md` en la raíz del proyecto.

**No implementar:** todo lo de estructura de mercado, cobertura y operación
intradía.

---

## 7. La lectura de fondo

Este documento y el artículo anterior (Fable 5.2) llegan al mismo sitio desde
ángulos distintos: **la disciplina de medir es el producto, no la estrategia**.

El artículo lo demuestra con 0 de 18 candidatos aprobados. Este documento lo
demuestra con una escalera de papel a real que exige 30 episodios reconciliados
antes de arriesgar un centavo, y con una lista de ocho pruebas que ninguna
estrategia casual sobrevive.

Los dos son, sin proponérselo, argumentos a favor de lo que este repositorio ya
es. Pero también son un aviso: **la disciplina de medir ya no es un
diferenciador**. Está publicada, con números concretos y umbrales copiables.

Lo que sigue siendo nuestro, y no está en ninguno de los dos documentos, es que
nuestro sistema **ya dijo que no** — con 85 candidatos, dos supervivientes y
ambos perdedores después. Ese resultado es la prueba, no la promesa.
