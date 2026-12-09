# Reglas y Preferencias del Asistente (AGENTS.md)

Este archivo define las reglas de comportamiento, diseño y estructura del proyecto.

## Arquitectura y Rutas del Proyecto (Fuddi)

Fuddi está compuesto por dos aplicaciones que comparten backend (Next.js API Routes / Firebase):

- **App Web y Backend (Next.js / TypeScript / Firebase)**: `c:\Users\Lenovo\fuddiverso`
- **App Android (Tienda — Kotlin / Jetpack Compose)**: `c:\Users\Lenovo\AndroidStudioProjects\fuddi-tienda`

### Publicación de OTA (App Android)

Para compilar y publicar una nueva versión OTA de la app Android:

1. Ejecutar desde `c:\Users\Lenovo\AndroidStudioProjects\fuddi-tienda`:
   ```powershell
   node publish_tienda_update.js "Descripción de los cambios de la versión" --bump
   ```
2. El script `publish_tienda_update.js` realiza todo el flujo automáticamente:
   - Incrementa `versionCode` y `versionName` en `app/build.gradle.kts` (cuando se pasa `--bump`).
   - Compila el APK optimizado (`:app:assembleRelease`) usando el JBR de Android Studio (`C:\Program Files\Android\Android Studio\jbr`).
   - Sube el APK a Firebase Storage (`fuddi-tienda-v<versionCode>.apk`), actualiza los metadatos OTA en Firestore (`appConfig/tienda_android`) y conserva solo las últimas 3 versiones en Storage.
   - Requiere sesión activa de Firebase CLI (`firebase login`).
   - **Redacción de notas de versión**: La descripción que se pasa al script se muestra públicamente en la web (`/download`) y en el aviso de actualización de la app. Debe redactarse siempre en **lenguaje natural, claro y cercano para todo público** (evitando términos técnicos como OTA, Firestore, endpoints, Baileys, etc.) y **estructurada como lista de ítems** (un ítem por cada novedad o tema separado por `\n`, por ejemplo `"- Tema 1\n- Tema 2"`), nunca como un solo párrafo extenso.
3. Si solo se necesita compilar/verificar con Gradle sin publicar, definir `$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"` antes de ejecutar `.\gradlew.bat`.

## Reglas de Comunicación e Idioma

- **Idioma Obligatorio**: Todas las respuestas y explicaciones del asistente deben ser en **español**.
- **Planes de Implementación**: Todos los planes de implementación y diseño (`implementation_plan.md`, `task.md`, `walkthrough.md`) deben redactarse en **español**.
- **Enlaces**: Mantener siempre enlaces clicables para archivos y símbolos usando el esquema `file://`.

## Directrices de Diseño y Estética

- **Estética Premium**: La aplicación debe tener un diseño visual de alta calidad, moderno, con combinaciones de colores armónicas (evitando colores puros como rojo, azul o verde genéricos).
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
