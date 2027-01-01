# Guía de publicación — Google Play y App Store

Estado de la preparación y pasos exactos que faltan. Complementa a [DEPLOY.md](DEPLOY.md)
(despliegue del backend) y a la carpeta [store-assets/](store-assets/).

## ✅ Ya preparado (en este repo)

| Qué | Dónde |
|---|---|
| Política de privacidad | [privacy.html](privacy.html) — quedará pública al desplegar el frontend |
| Términos de servicio | [terms.html](terms.html) |
| Enlaces legales dentro de la app | Inicio, formulario de cuenta y Perfil |
| Textos de ficha (descripciones, keywords, justificación de cámara, `NSCameraUsageDescription`) | [store-assets/listing.md](store-assets/listing.md) |
| Respuestas para Data Safety (Play), App Privacy (Apple) e IARC | [store-assets/data-safety.md](store-assets/data-safety.md) |
| Feature graphic 1024×500 (Play) | store-assets/feature-graphic-1024x500.png |
| Ícono 1024×1024 sin alfa (App Store) | store-assets/appstore-icon-1024.png |
| 8 capturas de teléfono 1179×2556 (claro/oscuro) | store-assets/screenshots/ |
| Configuración TWA de Android (Bubblewrap) | [twa-manifest.json](twa-manifest.json) |
| Plantilla de verificación de dominio Android | [.well-known/assetlinks.json](.well-known/assetlinks.json) |
| Script de build del frontend | `node scripts/build-dist.mjs [https://api.tudominio.com]` → `dist/` |
| Manifest PWA con `id` y `categories` | [manifest.json](manifest.json) |

## ⛔ Bloqueantes que solo tú puedes hacer

1. **Desplegar el backend** con dominio real + HTTPS + PostgreSQL (guía completa en
   [DEPLOY.md](DEPLOY.md)). Sin esto no hay cuentas ni compras, y la TWA de Android ni siquiera
   se puede verificar (necesita el dominio).
2. **Llaves de pago live** (Stripe/PayPal/MercadoPago verificadas) — y antes de eso, decidir el
   **modelo de cobro en tiendas** (ver sección 4 de
   [store-assets/data-safety.md](store-assets/data-safety.md): IAP nativo vs. solo web).
3. **Validar el escaneo del cubo físico en un teléfono real.** El detector (escáner v30) está
   validado en pantalla y papel; falta la confirmación de punta a punta con tu cubo impreso.
4. **Cuentas de desarrollador:** Google Play Console ($25 una vez) y Apple Developer ($99/año).
5. **Compilar iOS** requiere un Mac (o servicio cloud: Codemagic, Ionic Appflow).

## 📦 Android (TWA con Bubblewrap) — pasos exactos

Requisitos: Node 20+, JDK 17 y Android SDK (Bubblewrap ofrece instalarlos solo la primera vez).

```bash
# 1. Despliega el frontend (dist/) en tu dominio con HTTPS
node scripts/build-dist.mjs https://api.TU-DOMINIO
# ... sube dist/ al servidor (ver DEPLOY.md §4.1)

# 2. Edita twa-manifest.json: reemplaza TU-DOMINIO por el dominio real

# 3. Genera el proyecto y el APK/AAB (crea el keystore la primera vez; GUARDA la contraseña)
npx @bubblewrap/cli build

# 4. Copia la huella SHA-256 del keystore en .well-known/assetlinks.json:
keytool -list -v -keystore android.keystore -alias ciphercube | grep SHA256
#    → pega el valor en assetlinks.json, vuelve a desplegar el frontend y comprueba:
#    https://TU-DOMINIO/.well-known/assetlinks.json

# 5. Sube app-release-bundle.aab a Play Console (prueba interna primero)
```

En Play Console: ficha (textos de `store-assets/listing.md`), gráficos (`store-assets/`),
Data safety e IARC (`store-assets/data-safety.md`), y la URL de privacidad
`https://TU-DOMINIO/privacy.html`.

> **Nota:** no subas `android.keystore` a git. Si lo pierdes no podrás actualizar la app.

## 🍎 iOS (Capacitor) — pasos exactos (en un Mac)

```bash
# En una carpeta nueva (o en este repo si prefieres)
npm init -y
npm install @capacitor/core @capacitor/cli
npx cap init CipherCube app.ciphercube.ios --web-dir=dist

# Genera dist/ apuntando a tu API y añade la plataforma
node scripts/build-dist.mjs https://api.TU-DOMINIO
npx cap add ios
npx cap sync ios
npx cap open ios   # abre Xcode
```

En Xcode:
- `Info.plist`: añade `NSCameraUsageDescription` (texto exacto en
  [store-assets/listing.md](store-assets/listing.md)) y `ITSAppUsesNonExemptEncryption = NO`.
- Firma con tu equipo de desarrollador y sube con Product → Archive.

⚠️ La cámara dentro de WKWebView (getUserMedia) requiere iOS 14.3+. Pruébala en dispositivo real
antes de enviar a revisión; si diera problemas, el plan B es el plugin
`@capacitor-community/camera-preview`.

⚠️ Guideline 4.2 (minimum functionality): en la revisión, resalta en las "Notes for Review" que el
cifrado, el escáner de cámara y la corrección de errores corren nativamente en el dispositivo y
funcionan offline — no es un sitio web envuelto.

## 🧭 Orden recomendado

1. Validar escaneo físico en tu teléfono (bloqueante de producto, no de tienda).
2. Desplegar backend + frontend con dominio real (DEPLOY.md).
3. Decidir modelo de cobro en tiendas → si es IAP, implementarlo antes de empaquetar.
4. Android primero (más barato y rápido de revisar), iOS después.
5. Subir a prueba interna/TestFlight, probar compra sandbox de punta a punta, y recién entonces
   pasar a producción.
