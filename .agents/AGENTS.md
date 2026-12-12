# Reglas y Preferencias del Asistente (AGENTS.md)

Este archivo define las reglas de comportamiento, diseño y estructura del proyecto.

## Arquitectura y Rutas del Proyecto (Fuddi)

Fuddi está compuesto por tres aplicaciones que comparten backend (Next.js API Routes / Firebase / Cloud Functions):

- **App Web y Backend (Next.js / TypeScript / Firebase)**: `c:\Users\Lenovo\fuddiverso`
- **App Android (Tienda — Kotlin / Jetpack Compose)**: `c:\Users\Lenovo\AndroidStudioProjects\fuddi-tienda`
- **App Android (Delivery — Kotlin / Jetpack Compose)**: `c:\Users\Lenovo\AndroidStudioProjects\fuddi-delivery`

### Publicación de OTA (Apps Android)

Para compilar y publicar una nueva versión OTA de las apps Android:

1. **Fuddi Tienda** — ejecutar desde `c:\Users\Lenovo\AndroidStudioProjects\fuddi-tienda`:
   ```powershell
   node publish_tienda_update.js "Descripción de los cambios de la versión" --bump
   ```
   - Sube el APK a Firebase Storage (`fuddi-tienda-v<versionCode>.apk`) y actualiza Firestore (`appConfig/tienda_android`).

2. **Fuddi Delivery** — ejecutar desde `c:\Users\Lenovo\AndroidStudioProjects\fuddi-delivery`:
   ```powershell
   node publish_delivery_update.js "Descripción de los cambios de la versión" --bump
   ```
   - Sube el APK a Firebase Storage (`fuddi-delivery-v<versionCode>.apk`) y actualiza Firestore (`appConfig/delivery_android`).

3. Ambos scripts realizan todo el flujo automáticamente:
   - Incrementan `versionCode` y `versionName` en `app/build.gradle.kts` (cuando se pasa `--bump`).
   - Compilan el APK optimizado (`:app:assembleRelease`) usando el JBR de Android Studio (`C:\Program Files\Android\Android Studio\jbr`).
   - Suben el APK a Firebase Storage, actualizan los metadatos OTA en Firestore y conservan solo las últimas 3 versiones en Storage.
   - Requieren sesión activa de Firebase CLI (`firebase login`).
   - **Redacción de notas de versión**: La descripción que se pasa al script se muestra públicamente en la web (`/download`) y en el aviso de actualización de la app. Debe redactarse siempre en **lenguaje natural, claro y cercano para todo público** (evitando términos técnicos como OTA, Firestore, endpoints, Baileys, etc.) y **estructurada como lista de ítems** (un ítem por cada novedad o tema separado por `\n`, por ejemplo `"- Tema 1\n- Tema 2"`), nunca como un solo párrafo extenso.
4. Si solo se necesita compilar/verificar con Gradle sin publicar, definir `$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"` antes de ejecutar `.\gradlew.bat`.

## Reglas de Comunicación e Idioma

- **Idioma Obligatorio**: Todas las respuestas y explicaciones del asistente deben ser en **español**.
- **Planes de Implementación**: Todos los planes de implementación y diseño (`implementation_plan.md`, `task.md`, `walkthrough.md`) deben redactarse en **español**.
- **Enlaces**: Mantener siempre enlaces clicables para archivos y símbolos usando el esquema `file://`.

## Directrices de Diseño y Estética

- **Guía de Diseño Oficial**: Consultar siempre [DESIGN_GUIDE.md](file:///c:/Users/Lenovo/fuddiverso/.agents/DESIGN_GUIDE.md) como fuente de verdad para colores, tipografía, geometría y componentes en Web (Next.js) y Android (Jetpack Compose).
- **Estética Premium**: Diseño cálido, gastronómico y artesanal — fondo crema `#F9F5E9`, tarjetas blancas `#FFFFFF` con bordes arena `#E8E1D3`, texto espresso `#1F1A17`.
- **Formularios Minimalistas (Sin fondo sobre fondo)**: Nunca anidar capas innecesarias en formularios (evitar contenedor con fondo → tarjeta interior blanca → recuadro del campo). Colocar los campos directamente sobre una sola superficie limpia (p. ej. el propio modal o contenedor base en blanco) con espaciado generoso y bordes sutiles.
- **Personalidad y Botones Primarios (CTA)**:
  - **Fuddi es un proyecto relajado y cercano** (no corporativo). **Evitar botones primarios en neutro casi negro** (`bg-gray-900` / `bg-black`).
  - Usar **Carmesí Fuddi (`#C11640`, hover `#A31135`)** en formato pill (`rounded-full`) para CTAs principales de conversión, y **Verde Bosque (`#465945`)** como complementario natural para chips activos, badges de origen/disponibilidad y botones rápidos `+`.
  - Nunca usar colores claros/brillantes (como `#ff6a8c`) con texto blanco si no alcanzan al menos `4.5:1` de contraste WCAG AA.
- **Directrices de Tipografía Principal (Basadas en [username])**:
  - **Nombre de la Tienda**: Utilizar peso súper enérgico `font-black` (900), color principal `text-gray-900`, interletrado ajustado `tracking-tight` e interlineado apretado `leading-tight`.
  - **Nombre del Producto**: Utilizar peso destacado `font-black` (900), color principal `text-gray-900`, interletrado `tracking-tight` y `leading-tight`.
  - **Descripción (Tienda / Producto)**: Utilizar peso medio `font-medium` (500) o regular, color secundario `text-gray-500` / `text-gray-700` e interlineado relajado `leading-relaxed`.
- **Sin Marcadores de Posición**: Evitar el uso de imágenes placeholder genéricas. En su lugar, generar recursos reales o descriptivos.

## Estructura de la Aplicación y Desarrollo

- **Rutas de Next.js**: Utilizar el App Router de Next.js (`src/app/...`) para páginas nuevas.
- **Componentes**: Diseñar componentes enfocados, reutilizables y con tipado estricto en TypeScript.
- **Bases de Datos y Firebase**:
  - Las suscripciones en tiempo real deben limpiarse correctamente en los hooks de efecto (`useEffect`) retornando la función de desuscripción.
  - Asegurar la compatibilidad con el entorno offline usando colas y validaciones locales.

No uses el navegador dom, es muy tardado
