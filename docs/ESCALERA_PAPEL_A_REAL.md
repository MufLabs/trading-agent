# Escalera de papel a real

**Estado actual: peldaño 0.** Ninguna estrategia ha superado la puerta, no hay
ventaja medida y no hay capital asignado. Este documento no describe algo que
hayamos logrado; describe las condiciones que tendrían que cumplirse para pasar
al siguiente peldaño, escritas **antes** de necesitarlas.

Escribirlas antes es el punto. Una condición de avance redactada después del
resultado no es una condición, es una justificación.

---

## Por qué una escalera y no un interruptor

Hoy el sistema tiene dos estados: `AGENT_DRY_RUN=true` (no manda órdenes) y
`false` (manda órdenes a Alpaca en modo paper). No hay nada entre ellos, y esa
falta de estados intermedios es peligrosa: obliga a saltar de "no probado" a
"operando" en un solo paso.

La escalera añade peldaños donde cada uno tiene **condiciones de entrada
verificables** y **criterios de retroceso**. Un peldaño no se gana por tiempo
transcurrido ni por confianza; se gana porque los artefactos del repositorio lo
demuestran.

Los artefactos que se usan como prueba ya existen:

| Artefacto | Qué demuestra |
| --- | --- |
| `services/backtest/grid_result.json` | qué se probó y qué falló, con números |
| `services/backtest/holdout_audit.jsonl` | cuántas veces se abrió el holdout y con qué resultado |
| `services/backtest/rejections.jsonl` | presupuesto de búsqueda consumido (hipótesis distintas) |
| tabla `trades` | cada ciclo, su estado, su etapa y su motivo de rechazo |
| eventos `DRAWDOWN_HALT_*` | si la parada automática se disparó y si se pudo persistir |

---

## Peldaño 0 — Hipótesis (donde estamos)

**Qué hay:** un arnés de medición completo y ninguna estrategia validada.
85 combinaciones evaluadas, 2 superaron la puerta, 0 abrieron el holdout este
round. Las dos que lo abrieron en un round anterior perdieron contra comprar y
mantener.

**Qué se permite:** backtests, análisis, cambios de código, documentación.
Nada de órdenes, ni siquiera en paper, presentadas como si la estrategia
funcionara.

**Qué se prohíbe explícitamente:** declarar una ventaja. `AGENT_EXPECTED_EDGE_PCT`
debe quedar sin definir. La puerta R5 rechazará cada orden y ese rechazo es
correcto.

**Para subir al peldaño 1** hacen falta las tres cosas juntas:

1. Un candidato que supere los cinco controles de la puerta.
2. Ese mismo candidato tiene que superar **estabilidad de vecindad** — no puede
   ser un pico aislado, y su familia no puede estar perdiendo dinero.
3. Tiene que superar **la prueba de suerte** con potencia suficiente, o quedar
   registrado explícitamente como sin potencia (lo cual no es un aprobado, es un
   "no se pudo determinar").

El punto 3 tiene una trampa que conviene decir en voz alta: con cinco operaciones
la prueba **no tiene potencia**. En ese caso el peldaño no se sube por haber
pasado, se sube por haber acumulado más historia. Añadir años de datos es la
respuesta, no bajar el listón.

---

## Peldaño 1 — Puerta superada, holdout sin abrir

**Qué significa:** existe una hipótesis que sobrevivió a la búsqueda y a los
filtros previos. Todavía no ha visto datos que no se usaron para elegirla.

**Condición de entrada:** un registro en `grid_result.json` con
`verdict = PASSED`, `stability.stable = true`, y la prueba de suerte ejecutada y
documentada (con o sin potencia).

**Qué se permite:** abrir el holdout **una vez**.

**Qué se prohíbe:** tocar los parámetros después de ver el holdout. Si se tocan,
el holdout deja de ser out-of-sample y el candidato vuelve al peldaño 0 con una
nueva identidad — y el registro de rechazos conservará el anterior.

**Criterio de retroceso:** si el holdout no supera a comprar y mantener, se
vuelve al peldaño 0. Sin excepciones, sin "casi". Ya nos pasó dos veces.

---

## Peldaño 2 — Holdout superado

**Condición de entrada:** `holdout_audit.jsonl` muestra **una** revelación para
ese ticker, con retorno superior a comprar y mantener en la misma ventana, y esa
revelación es la primera de ese candidato.

**Por qué "la primera" importa:** una segunda mirada no es una confirmación, es
el mismo dato gastado dos veces. El archivo de auditoría existe precisamente para
que esto sea visible en lugar de silencioso.

**Qué se permite:** operar en **paper** con `AGENT_DRY_RUN=false` contra Alpaca
paper, con `AGENT_EXPECTED_EDGE_PCT` fijado al valor medido.

**Qué se prohíbe:** dinero real. Un holdout superado con 301 velas sigue siendo
una muestra pequeña.

---

## Peldaño 3 — Paper con historial

**Condiciones de entrada, todas verificables en la tabla `trades`:**

| Condición | Cómo se comprueba |
| --- | --- |
| ≥ 30 ciclos completos | contar filas con `status` terminal |
| 0 ciclos con `status = FAILED` | consulta directa |
| 0 resultados `unclassified` | clasificación de resultados (§ *abajo*) |
| 0 eventos `DRAWDOWN_HALT_NOT_PERSISTED` | el halt debe poder persistirse |
| Ninguna orden ejecutada sin `client_order_id` | trazabilidad completa |
| Discrepancia de saldo < 1% entre broker y snapshots | comparación de `equity_usd` |

**Qué significa "0 unclassified":** cada ciclo tiene que poder atribuirse a una
causa — modelo, condiciones, ejecución o esperado. Un ciclo que no encaja en
ninguna es un hueco en la instrumentación, no un caso raro.

**Criterio de retroceso:** cualquier `FAILED`, cualquier halt no persistido, o
más de un 10% de ciclos sin clasificar devuelve al peldaño 2 hasta corregirlo.

---

## Peldaño 4 — Paper sostenido

**Condiciones de entrada:**

- ≥ 90 días naturales en paper (no 90 ciclos: el tiempo cubre regímenes).
- La caída máxima realizada no supera el límite de R6 (10% desde el máximo).
- La estrategia sigue batiendo a comprar y mantener **en paper**, no solo en el
  backtest.
- El número de operaciones es coherente con el del backtest (±50%). Si en paper
  opera cinco veces más, la diferencia entre backtest y realidad es el problema.

**Criterio de retroceso:** volver al peldaño 3 si la ventaja desaparece. Que
desaparezca es el resultado más probable y no es un fracaso del sistema: es el
sistema funcionando.

---

## Peldaño 5 — Capital mínimo real

**Condición de entrada:** todo lo anterior, más una decisión explícita y escrita
del propietario de que está dispuesto a perder ese importe completo.

**Importe:** entre 10 y 50 USD. No más. La razón no es prudencia genérica: con
$10 cada operación paga costes que son un porcentaje grande del notional, y el
objetivo de este peldaño es **verificar la fontanería con dinero real**, no ganar.

**Qué se verifica aquí y en ningún otro sitio:**

- que la orden llega al broker y se llena como esperábamos;
- que los costes reales coinciden con el modelo (±20%);
- que el halt por caída se dispara y se puede reanudar;
- que el audit guarda lo que creemos que guarda.

**Criterio de retroceso:** una sola discrepancia de costes superior al 20%, o un
halt que no se dispare cuando debía, devuelve al peldaño 4.

---

## Peldaño 6 — Escala

No se define aquí. Escalar una ventaja que no existe multiplica la pérdida, y
escribir las condiciones de escala antes de tener una ventaja medida sería
teatro. Este peldaño se redacta cuando el peldaño 5 esté completo.

---

## Las tres reglas que no cambian en ningún peldaño

1. **Nunca se afloja un umbral para aprobar.** Si un cambio de umbral hace que
   algo pase, el cambio es sospechoso por definición. El cambio a caída relativa
   se aceptó precisamente porque **no** aprobó nada.
2. **Nunca se abre el holdout dos veces.** No porque sea técnicamente imposible,
   sino porque deja de significar lo que dice.
3. **Un resultado negativo se publica igual que uno positivo.** El repositorio
   vale por los "no" que contiene, no por los "sí".

---

## Nota sobre el lenguaje

Esta escalera habla de "ventaja medida" y no de "estrategia ganadora" a
propósito. Una ventaja medida es un número con una muestra, una incertidumbre y
una fecha. "Ganadora" es una conclusión que nadie puede verificar. El sistema
solo puede producir lo primero.
