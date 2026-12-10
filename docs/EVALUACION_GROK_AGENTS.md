# Evaluación — “Full Tutorial Guide: Grok AGENTS”

**Fuente:** <https://x.com/Bober_smart/status/2091901718061531571>  
**Fecha de la publicación:** 2026-08-24  
**Estado:** evaluación documental. **No se hicieron cambios de código.**

---

## ✅ 1. Qué se leyó realmente

La publicación es una **guía general de Grok Bot / Grok AGENTS**. No es un artículo de trading, no contiene una estrategia, no muestra backtests y no da números de rentabilidad.

Presenta a Grok Bot como un sistema de “compañeros de IA” que:

- ✅ trabajan en una computadora en la nube;
- ✅ usan navegador, archivos y terminal;
- ✅ pueden coordinarse y entregarte trabajo para aprobación;
- ✅ guardan tareas repetidas como *skills* y *routines*;
- ✅ piden aprobación o toman control humano para contraseñas, 2FA, CAPTCHA o pagos.

Enlaces seguidos:

- ✅ `https://x.ai/bot` — página de producto.
- ✅ `https://cursor.com/bot/onboarding` — acceso / autenticación.
- ✅ `https://docs.x.ai/grok-bot/overview` — documentación oficial (hoy redirige a `docs.grok.com`).
- ✅ Secciones oficiales revisadas: `computer-and-apps`, `approvals-security-and-privacy`, `vault`, `security-faq`.

Además, la búsqueda encontró **otra publicación del mismo autor** con 8 agentes de trading y una ganancia declarada de $8,700 semanales. **Esa publicación no está enlazada en el artículo evaluado** y se trata por separado más abajo.

---

## ✅ 2. Hechos verificados en la documentación oficial

### ✅ 2.1 Una sola computadora compartida

La documentación dice literalmente:

> “Every Bot on your account uses the same computer.”

> “The computer is assigned to your user account, not an individual Bot.”

> “Browser cookies and signed-in sessions are shared.”
> “Files are visible to every Bot.”
> “Command-line credentials are shared.”

La aclaración clave:

> “The screens are separate work surfaces, not separate security boundaries.”

Es decir:

- ✅ Entre **usuarios distintos** hay aislamiento estricto (microVM dedicada).
- ❌ Entre **bots de la misma cuenta** no hay aislamiento de seguridad.
- ✅ Un bot puede continuar archivos, sesiones y credenciales de otro.

### ✅ 2.2 Aprobaciones

La documentación oficial confirma:

- ✅ Auto Review está activo por defecto.
- ✅ Reglas “Ask first” detienen acciones coincidentes.
- ✅ “Ask first” gana si choca con una regla “Allow automatically”.
- ✅ Las aprobaciones cubren acciones como enviar mensajes, pagar, borrar, publicar o cambiar permisos.
- ✅ Una aprobación **no revierte** trabajo ya realizado.

Texto relevante:

> “An approval controls the proposed action. It does not reverse work already completed.”

### ✅ 2.3 Secretos

La documentación oficial confirma:

> “Never paste a password, one-time code, or API key into ordinary chat, a Shell command, or a file on the computer.”

Los secretos se manejan mediante:

- ✅ Vault: contraseñas y tarjetas.
- ✅ Secure Form: valores escritos directamente en la página sin que el modelo los vea.
- ✅ Secure secret card: claves API enmascaradas, excluidas del historial.
- ✅ Take over / Take control: el humano completa el paso sensible.

### ✅ 2.4 Borrar un bot no limpia sus huellas

La documentación oficial dice:

> “Deleting a Bot does not remove shared-computer files or browser sessions.”

Y recomienda:

1. ✅ pausar rutinas;
2. ✅ cerrar sesión en los sitios;
3. ✅ desinstalar conectores y revocar autorización en el servicio de origen;
4. ✅ borrar archivos sensibles de `/workspace`;
5. ✅ recién entonces ocultar o borrar el bot.

### ✅ 2.5 Límites de la versión gratuita/equipo

- ✅ Audit logs, Action Recording y OpenTelemetry Export son **Enterprise only**.
- ✅ Network Controls es **Enterprise only**.
- ✅ La lista de modelos permitidos por equipo **no gobierna** a Grok Bot.
- ✅ No hay despliegue on-premises ni imagen propia.

---

## ✅ 3. La publicación de trading del mismo autor: no es evidencia

La publicación relacionada afirma:

- ✅ 8 agentes: SEARCH, RISK, SNIPER, WHALE, RUG, EXIT, SHILL y HEAD OF DESK.
- ✅ 164 tokens escaneados, 21 configuraciones, 8 operaciones.
- ✅ $8,700 de ganancia neta semanal, “después de comisiones”.
- ✅ $200/mes frente a $550,000/año en analistas.
- ✅ “sin VPS, sin código, en una noche”.
- ✅ Elon Musk habría republicado la guía.

### ✅ Lo que se verificó

- ✅ El autor **sí publicó** esas afirmaciones.
- ✅ Usuarios respondieron: “Tried this and it doesn't work”.
- ✅ Un revisor afirmó que el video es una maqueta con tokens sin sentido y curva de capital irrealista.
- ✅ Otro usuario alegó que el video fue copiado de `@Corki_0x`, mostraba 6 agentes —no 8—, estaba marcado como *illustrative*, y multiplicó la cifra de $7,351 a $14,880.
- ✅ La afirmación sobre Elon Musk está **disputada y sin evidencia** en el material revisado.

### ✅ Conclusión sobre esa publicación

❌ No es aplicable como evidencia para nuestra app.  
❌ No aporta backtest, comisiones, drawdown, tasa de aciertos ni auditoría verificable.  
✅ La idea de separar roles —buscador, riesgo, salida, jefe de mesa— es razonable como **arquitectura de investigación**.  
✅ La promesa de “configuras 8 bots y te duermes ganando” contradice la propia documentación oficial, que insiste en aprobaciones, capital limitado, paper trading y posible error de los agentes.

---

## ✅ 4. Aplicabilidad a `Trading_Agent`

| Idea de Grok Bot | ¿Aplica? | Qué hacemos nosotros |
|---|---|---|
✅ Agentes con roles distintos | ⚠️ Parcial | Ya existe el cerebro multiagente Python (`TradingAgents` vía Tauric), pero el orquestador TS sigue siendo determinista |
✅ Una computadora compartida | ❌ Como diseño, ✅ como advertencia | No copied. Nuestro modelo no tiene credenciales ni herramientas del broker |
✅ Aprobaciones para acciones sensibles | ✅ Ya aplica | `dry run` por defecto, admin secret, kill switch de dos pasos, reanudación humana |
✅ Secretos fuera del chat | ✅ Ya aplica, reforzado | `.env.local` privado, service-role solo servidor, claves rotadas tras exposición accidental |
✅ Borrar bot ≠ revocar acceso | ✅ Ya aplica | Rotamos Supabase, Alpaca y contraseñas internas en la fuente, no solo en archivos |
✅ Rutinas y skills | ⚠️ Solo fuera de trading | Podrían servir para resúmenes semanales del ledger, no para ordenes |
✅ “8 agentes ganando mientras duermes” | ❌ No aplica | No hay ventaja medida; R5 rechaza cada orden |
✅ “Sin código, sin VPS” | ❌ No aplica | Nuestra app es código auditable con tests, migraciones y backtests honestos |
✅ Audit logs enterprise-only | ❌ No aplica | Nuestro audit trail propio ya funciona sin plan enterprise |

---

## ✅ 5. Recomendación concreta

### ✅ Adoptar

- ✅ Mantener la **separación de roles** dentro del razonamiento, sin dejar que el modelo decida el flujo.
- ✅ Mantener **aprobación humana** para acciones consecuentes: ya está en el kill switch y en la reanudación.
- ✅ Mantener **secretos solo en el servidor** y nunca en el chat.
- ✅ Tratar cada bot/agente externo como **no aislado**: si se usa Grok Bot para tareas del proyecto, no poner `.env.local`, claves de Alpaca ni sesiones de Supabase en la computadora compartida. ✅ Rotar siempre las claves en la fuente original, no solo en el bot.
- ✅ Si algún día se usa Grok Bot, que sea para **investigación, resúmenes o documentación**, nunca para ejecutar órdenes.

### ✅ No adoptar

- ❌ No conectar Grok Bot a la wallet ni al broker de la app.
- ❌ No copiar la idea de “SNIPER” ni ejecución automática de baja latencia.
- ❌ No usar las cifras de $8,700 como evidencia de diseño.
- ❌ No sustituir nuestro núcleo de riesgo por descripciones en lenguaje natural de un bot.
- ❌ No asumir que “bot distinto” significa “permisos distintos”.

### ✅ Cambio de código recomendado

**Ninguno en este momento.**

La publicación aporta confirmación de buenas prácticas que ya tenemos, y una advertencia de seguridad que conviene respetar. No aporta una funcionalidad nueva que justifique modificar el worker, el risk kernel o el dashboard.

---

## ✅ 6. Frase final

**Grok Bot es una herramienta útil para coordinar trabajo ofimático y de investigación; no es una prueba de ventaja de trading ni un reemplazo para nuestro núcleo determinista de riesgo.**

Lo aplicable es su modelo de **aprobaciones y manejo de secretos**.  
Lo no aplicable es su relato de **trading automático rentable sin ingeniería**.

---

## ✅ Fuentes consultadas

- <https://x.com/Bober_smart/status/2091901718061531571>
- <https://r.jina.ai/http://x.com/Bober_smart/status/2091901718061531571>
- <https://x.ai/bot>
- <https://cursor.com/bot/onboarding>
- <https://docs.x.ai/grok-bot/overview> → <https://docs.grok.com/grok-bot/overview>
- <https://docs.grok.com/grok-bot/computer-and-apps>
- <https://docs.grok.com/grok-bot/approvals-security-and-privacy>
- <https://docs.grok.com/grok-bot/vault>
- <https://docs.grok.com/grok-bot/security-faq>
- Publicación relacionada del mismo autor: <https://nitter.perennialte.ch/Bober_smart/status/2121686230467285097>
