# Formularios de datos — respuestas preparadas

Respuestas listas para los cuestionarios obligatorios de cada tienda. Se basan en lo que el código
realmente hace (backend: correo, hash de contraseña, plan, pagos por terceros, logs de auditoría
con IP; frontend: todo el cifrado local, cámara procesada en dispositivo, localStorage).

---

## 1. Google Play — "Seguridad de los datos" (Data safety)

**¿Tu app recopila o comparte alguno de los tipos de datos de usuario requeridos?** → Sí (solo si el usuario crea cuenta)

**¿Se cifran los datos en tránsito?** → Sí (HTTPS)

**¿Pueden los usuarios solicitar la eliminación de sus datos?** → Sí (por correo; indica la URL de privacy.html)

### Tipos de datos recopilados

| Tipo | ¿Recopilado? | ¿Compartido? | ¿Opcional? | Propósito |
|---|---|---|---|---|
| Información personal → Dirección de correo | Sí | No | Sí (solo con cuenta) | Gestión de la cuenta |
| Información personal → Nombre | Sí | No | Sí (campo opcional) | Gestión de la cuenta |
| Información financiera → Historial de compras | Sí | No | Sí | Gestión de la cuenta |
| Información financiera → Datos de pago | **No** (los procesa Stripe/PayPal/MercadoPago directamente) | — | — | — |
| Fotos y videos | **No** (la cámara se procesa en el dispositivo, nada se recopila) | — | — | — |
| Archivos y documentos | **No** (se cifran localmente, nunca se suben) | — | — | — |
| IDs del dispositivo | No | — | — | — |
| Ubicación | No | — | — | — |

> Nota sobre "App activity"/registros: los logs de auditoría del backend guardan IP y eventos de
> sesión con fines de seguridad. En el formulario de Play esto se declara como
> **"Información personal → Otra información"**, propósito **"Fraud prevention, security and compliance"**, no compartido.

### Prácticas de seguridad
- Datos cifrados en tránsito: **Sí**
- Mecanismo de eliminación: **Sí**
- Comprometido con la Play Families Policy: **No aplica** (no dirigida a niños)
- Revisión de seguridad independiente: **No**

---

## 2. App Store — "App Privacy" (nutrition label)

**Data Used to Track You:** Ninguno.

**Data Linked to You** (solo si el usuario crea cuenta):
- Contact Info → Email Address — App Functionality
- Identifiers → User ID — App Functionality
- Purchases → Purchase History — App Functionality

**Data Not Linked to You:**
- Diagnostics → ninguno (no hay crash reporting de terceros)

**No recopilado en absoluto:** fotos/videos (cámara procesada en dispositivo), ubicación,
contactos, datos de salud, historial de navegación, datos financieros sensibles (los maneja el
proveedor de pago).

---

## 3. Clasificación de contenido

### IARC (Play Console) — respuestas al cuestionario
- Categoría de la app: **Utilidad / Herramienta**
- ¿Violencia, miedo, contenido sexual, lenguaje soez, drogas? → **No** a todo
- ¿Apuestas o simulación de apuestas? → **No**
- ¿Interacción entre usuarios (chat, contenido generado visible por otros)? → **No**
- ¿Comparte ubicación con otros usuarios? → **No**
- ¿Permite compras digitales? → **Sí** (planes de pago)
- Resultado esperado: **PEGI 3 / Everyone**

### App Store — Age Rating
- Todas las preguntas de contenido: **None**
- Compras: la app ofrece compras → se declara en la ficha
- Resultado esperado: **4+**
- Nota: Apple pregunta si la app usa cifrado (export compliance). Respuesta: **Sí, pero exenta**
  — usa cifrado estándar (AES) para proteger datos del usuario; califica para la exención
  (b)(1)/(b)(2) de las regulaciones EAR como "mass market". En App Store Connect marca
  `ITSAppUsesNonExemptEncryption = NO` en el Info.plist del wrapper para no tener que subir
  documentación en cada build.

---

## 4. Aviso sobre pagos dentro de la app (decisión pendiente)

Los planes Plus/Bóveda hoy se cobran con Stripe/PayPal/MercadoPago. **En las builds de tienda esto
incumple** Google Play Billing (para bienes digitales) y la Guideline 3.1.1 de Apple. Opciones:

1. **IAP nativo** (Play Billing + StoreKit) solo en las builds empaquetadas — requiere código
   nuevo en el wrapper y verificación de recibos en el backend (`/api/payments/...`).
2. **Solo lectura en la app**: la build de tienda no vende nada; el usuario compra en la web y la
   app solo refleja el plan. Apple lo tolera para apps tipo "reader" pero CipherCube no encaja
   claramente en esa categoría — riesgo de rechazo.
3. **Publicar sin planes de pago** en las builds de tienda (todo free) y monetizar solo en la web.

La opción 1 es la única 100 % segura en revisión si se venden planes dentro de la app.
