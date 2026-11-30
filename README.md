# CarDayLog

Portal privado de consulta de vehículos y documentos. El frontal público contiene HTML, CSS y JavaScript. La función de Vercel gestiona Google OpenID Connect y consulta la API privada con la identidad de la persona que ha iniciado sesión.

## Configuración

Importar este repositorio independiente en Vercel con Node.js 24 y el ajuste de framework «Other». La configuración del repositorio publica `public/` y la función `api/portal.js`. Elegir un dominio estable y configurar las variables siguientes para ese despliegue.

| Variable | Valor |
| --- | --- |
| PORTAL_ORIGIN | Origen HTTPS exacto del portal, por ejemplo `https://portal.example.org` |
| CAR_DAY_LOG_API_ORIGIN | URL HTTPS base de la API privada, incluido cualquier prefijo de proxy, por ejemplo `https://archivo.example.org/jumper-api/` |
| GOOGLE_CLIENT_ID | Identificador del cliente OAuth de tipo aplicación web |
| GOOGLE_CLIENT_SECRET | Secreto del mismo cliente |
| SESSION_KEY | Clave aleatoria de 32 bytes en Base64. Generar con `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"` |

Registrar en Google la URI exacta `PORTAL_ORIGIN/auth/callback`. El acceso solicita los ámbitos `openid email`, emplea código de autorización, PKCE S256, state y nonce. La sesión caduca como máximo al cabo de una hora. El usuario puede volver a identificarse. Para pruebas en una URL distinta, usar un dominio fijo de pruebas con su propio cliente, clave de sesión y origen de datos sintéticos.

## Contrato del archivo privado

Todas las llamadas siguientes se hacen desde el servidor con `Authorization: Bearer <Google ID token>`. El origen privado verifica firma, emisor, audiencia y caducidad del token y comprueba la invitación y los permisos efectivos para cada recurso.

| Ruta relativa a la API | Respuesta |
| --- | --- |
| GET v1/web/vehicles | `{ "vehicles": [{ "id": "...", "name": "..." }] }` |
| GET v1/web/vehicles/{vehicle}/documents | `{ "documents": [{ "id": "...", "title": "...", "category": "...", "date": "YYYY-MM-DD", "originalName": "...", "mimeType": "application/pdf", "sizeBytes": 1234 }] }` |
| GET v1/web/vehicles/{vehicle}/documents/{document}/link?disposition=inline | `{ "url": "https://archivo.example.org/jumper-api/v1/web/download/TICKET" }` |

La misma ruta de enlace acepta `attachment` para descargas. El origen privado devuelve una URL temporal HTTPS bajo su propia ruta de descarga, establece el tipo y la disposición de contenido y evita cachés compartidas. Los errores 401, 403 y 404 representan sesión inválida, acceso denegado y elemento ausente. Las cuentas reciben permisos en el origen privado. Este portal consulta la documentación ya importada.

## Verificación

Con Node.js 24, ejecutar `npm ci` y `npm test`. Las pruebas utilizan identificadores y documentos ficticios y simulan el origen privado. Para el recorrido real hacen falta las credenciales de Google, el despliegue de la API, un vehículo asignado y un usuario invitado.
