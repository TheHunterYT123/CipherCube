# Textos de ficha — Google Play y App Store

Copia y pega estos textos en Play Console / App Store Connect. Ajusta lo marcado con `[...]`.

---

## Nombre de la app
**CipherCube** (ambas tiendas; máx. 30 caracteres — usa 10)

## Subtítulo (App Store, máx. 30 caracteres)
> Cifrado físico, sin nube

## Descripción corta (Google Play, máx. 80 caracteres)
> Cifra secretos en cubos de color imprimibles. Todo en tu dispositivo, sin nube.

## Descripción larga (ambas tiendas, máx. 4000 caracteres)

> **Convierte tus secretos en objetos físicos.**
>
> CipherCube cifra contraseñas, frases semilla de wallets, notas privadas y los convierte en un patrón de colores que puedes imprimir y pegar en un cubo físico. Sin nube, sin servidores de secretos: el cifrado ocurre completo en tu dispositivo.
>
> **CÓMO FUNCIONA**
> 1. Escribe tu secreto y una frase maestra.
> 2. La app lo cifra con AES-256-GCM (la frase se convierte en clave con PBKDF2-SHA256 de 600,000 iteraciones o Argon2id).
> 3. Obtienes un patrón de colores imprimible con corrección de errores Reed-Solomon: tolera manchas, rayones y desgaste.
> 4. Para recuperarlo, escanea el cubo con la cámara e introduce tu frase maestra.
>
> **FUNCIONES**
> • Cifrado AES-256-GCM autenticado: si algo se altera, se detecta.
> • Corrección de errores Reed-Solomon: el cubo sobrevive daño físico parcial.
> • Volumen oculto: una frase señuelo revela contenido falso; solo la frase real revela tu secreto.
> • Bóveda con reparto Shamir: divide tu frase entre N cubos y recupérala reuniendo solo K de ellos — ideal para herencias digitales y custodia compartida.
> • Escáner en vivo: apunta la cámara a cada cara del cubo y se captura automáticamente.
> • Tres tamaños de cubo: Mini (hasta 972 bytes comprimidos), Estándar (2.8 KB) y Pro (6.4 KB).
> • Funciona sin conexión: cifra y descifra aunque no tengas internet.
> • Tema claro y oscuro.
>
> **PRIVACIDAD REAL**
> • Tu frase maestra nunca se transmite ni se guarda en ningún servidor.
> • Las imágenes de la cámara se procesan en el dispositivo; no se sube ningún fotograma.
> • La cuenta es opcional y solo gestiona tu plan y tus compras — jamás tus secretos.
> • Sin rastreadores ni publicidad.
>
> **PARA QUÉ SIRVE**
> • Guardar frases semilla de criptomonedas fuera de internet.
> • Custodiar contraseñas críticas en un objeto físico resistente.
> • Repartir la recuperación de un secreto entre familiares o socios (K-de-N).
>
> Tu secreto no vive en la nube de nadie. Vive en tu cubo.

## Palabras clave (App Store, máx. 100 caracteres)
> cifrado,seguridad,contraseñas,semilla,wallet,backup,AES,secretos,frase,offline,privacidad

## Categorías
- Google Play: **Herramientas** (alternativa: Productividad)
- App Store: **Utilidades** (secundaria: Productividad)

## URL de política de privacidad (obligatoria en ambas)
> https://[TU-DOMINIO]/privacy.html

## URL de términos
> https://[TU-DOMINIO]/terms.html

## Correo de contacto
> thehunter9856@gmail.com  *(considera crear soporte@[tu-dominio] antes de publicar)*

---

## Justificación del permiso de cámara

### Google Play (declaración de permisos / respuesta a revisión)
> CipherCube usa la cámara exclusivamente para escanear los cubos cifrados creados por el usuario
> y descifrarlos localmente. Los fotogramas se procesan en tiempo real en el dispositivo y no se
> almacenan ni se transmiten. Sin este permiso, la función principal de recuperación de secretos
> no está disponible (existe una alternativa de subir una imagen desde la galería).

### iOS — Info.plist (Capacitor)
```xml
<key>NSCameraUsageDescription</key>
<string>CipherCube usa la cámara solo para escanear tus cubos cifrados y descifrarlos en este dispositivo. Ninguna imagen se guarda ni se envía a internet.</string>
```

---

## Assets gráficos requeridos

| Asset | Tienda | Tamaño | Estado |
|---|---|---|---|
| Ícono de app | Play | 512×512 PNG | ✅ ya existe (`icons/icon-512.png`) |
| Ícono de app | App Store | 1024×1024 PNG sin alfa | ⚠️ generar desde el logo (sin transparencia) |
| Feature graphic | Play | 1024×500 PNG/JPG | ✅ `store-assets/feature-graphic-1024x500.png` |
| Capturas teléfono | Play | mín. 2, lado corto ≥320px | ✅ `store-assets/screenshots/` (regenerar en dispositivo real si quieres estado logueado) |
| Capturas iPhone 6.7" | App Store | 1290×2796 | ⚠️ requiere simulador/dispositivo iOS |
| Video promocional | ambas | opcional | — |
