# Guía de Diseño de Fuddi (Design System)

> **Documento vivo** para todo el ecosistema Fuddi: **App Web (Next.js / Tailwind CSS)** y **App Android (Kotlin / Jetpack Compose)**.
> Se irá ampliando y afinando por fases a medida que transformemos la plataforma.

---

## 1. Personalidad y Principios

- **Personalidad:** Gastronómica, artesanal, cálida, cercana y relajada. Fuddi se siente como un bistró moderno y apetitoso, **no** como una app corporativa fría.
- **Calidez sobre blanco clínico:** El lienzo principal es **crema cálido (`#F9F5E9`)** y las tarjetas flotan en **blanco puro (`#FFFFFF`)** con bordes arena ultra sutiles (`#E8E1D3`).
- **La comida es la protagonista:** Fotografía de alto apetito con tarjetas limpias, badges discretos y mucho aire visual.
- **Contraste garantizado (WCAG AA):** Todo texto sobre botones o badges debe superar **4.5:1** de contraste.
- **Sin estilo corporativo negro:** Evitar botones primarios en `bg-gray-900` / `bg-black`.

---

## 2. Paleta de Colores Oficial

| Token CSS / Rol | Nombre | Hex | Uso principal | Contraste c/ blanco |
| :--- | :--- | :--- | :--- | :--- |
| `--fuddi-canvas` | **Crema Cálido** | `#F9F5E9` | Fondo general de pantallas y drawers | — |
| `--fuddi-canvas-alt` | **Crema Arena** | `#F2ECE0` | Fondos de inputs, botones secundarios suaves, placeholders | — |
| `--fuddi-surface` | **Blanco Puro** | `#FFFFFF` | Tarjetas de producto, resumen de pedido, modales, buscador | — |
| `--fuddi-border` | **Arena Suave** | `#E8E1D3` | Bordes de tarjetas, divisores, contorno de chips inactivos | — |
| `--fuddi-crimson` | **Carmesí Fuddi** | `#C11640` | CTA principal (Confirmar pedido, Continuar), pin de ubicación, tab activo | **5.7:1 ✅** |
| `--fuddi-crimson-hover` | **Carmesí Profundo** | `#A31135` | Hover / estado presionado del CTA principal | **7.4:1 ✅** |
| `--fuddi-forest` | **Verde Bosque** | `#465945` | **Complementario natural:** chips activos, badges ("De origen", "Disponible"), botones `+` de agregar | **7.4:1 ✅** |
| `--fuddi-forest-hover` | **Bosque Profundo** | `#374736` | Hover / presionado de elementos en verde bosque | **9.6:1 ✅** |
| `--fuddi-ochre` | **Ocre Tostado** | `#D57713` | Banners promocionales (`from-[#C96C0F] to-[#E08A24]`), estrellas de rating, avisos cálidos | — |
| `--fuddi-ink` | **Espresso** | `#1F1A17` | Títulos, nombres de tiendas/productos, precios principales | **15.8:1 ✅** |
| `--fuddi-muted` | **Topo Cálido** | `#6E655D` | Descripciones, tiempos de entrega, subtítulos, íconos inactivos | **5.5:1 ✅** |

### Reglas de uso del color
1. **Un solo CTA dominante por vista:** En pantallas de conversión (Carrito, Checkout, Login), el botón principal es **Carmesí Fuddi (`#C11640`)** en formato pill (`rounded-full`).
2. **Complementario Verde Bosque (`#465945`) para selección y exploración:** Chips de filtro seleccionados, badges de atributos positivos/origen, botones rápidos `+` y detalles ecológicos o de frescura.
3. **Ocre Tostado (`#D57713`) solo para destacados:** Banners promocionales, descuentos y estrellas de calificación. No usarlo para botones genéricos.
4. **Prohibido en Fuddi:** Fondos rosa claro (`#ff6a8c`) con texto blanco, botones primarios negro/gris oscuro (`bg-gray-900`), y grises azulados fríos (`bg-slate-50`) como fondo base.

---

## 3. Tipografía

- **Familia principal (Web):** `Plus Jakarta Sans` (`font-jakarta`), cargada vía `next/font`.
- **Familia en Android (Compose):** `PlusJakartaSans` (o sans-serif geométrica redondeada equivalente).
- **Jerarquía:**
  - **Título de pantalla / Nombre de tienda:** `font-black` (800–900), `tracking-tight`, `leading-tight`, color `#1F1A17`.
  - **Título de sección (ej. "Recomendados para ti", "Tu pedido"):** `text-base` / `text-lg`, `font-extrabold`, `#1F1A17`.
  - **Nombre de producto:** `font-bold` / `font-extrabold`, `tracking-tight`, `leading-snug`, `#1F1A17`.
  - **Descripción / Metadatos (tiempo, subtítulos):** `font-medium`, `text-xs` / `text-sm`, `leading-relaxed`, `#6E655D`.
  - **Precios:** `font-extrabold` / `font-black`, `tabular-nums`, `#1F1A17` (o `#C11640` en ofertas).

---

## 4. Geometría, Sombras y Espaciado

- **Tarjetas (Productos, Resumen, Dirección, Pago):** `rounded-2xl` (`16px`–`20px`), fondo `#FFFFFF`, borde `1px solid #E8E1D3`, sombra cálida suave `shadow-[0_4px_20px_rgba(38,30,22,0.05)]`.
- **Botón CTA Principal:** `rounded-full` (pill completo), altura mínima `48px`–`52px` (`py-3.5 px-6`), sombra suave `shadow-[0_8px_20px_rgba(193,22,64,0.22)]`. Cuando aplica a compra, incluir precio + acción + flecha (ej. `$20.50 • Confirmar pedido →`).
- **Chips de filtro / categoría:** `rounded-full`, padding compacto (`px-3.5 py-1.5`), texto `text-xs font-semibold`.
  - Inactivo: `bg-white border border-[#E8E1D3] text-[#1F1A17] hover:bg-[#F2ECE0]`.
  - Activo: `bg-[#465945] border border-[#465945] text-white`.
- **Inputs / Buscador:** `rounded-xl` (`12px`–`14px`), fondo `#FFFFFF` (sobre crema) o `#F9F5E9` (sobre superficie blanca), borde `#E8E1D3`, `focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]`.
- **Formularios minimalistas (Sin fondo sobre fondo):** Evitar anidar contenedores con fondos contrastantes dentro de modales, drawers o pantallas de formulario (por ejemplo: fondo crema/gris → tarjeta blanca envolviendo los campos → campo con otro fondo). Usar **una sola superficie limpia** (ej. modal blanco `#FFFFFF`) y colocar los campos directamente sobre ella con espaciado generoso y divisores sutiles cuando haga falta.
- **Navegación Inferior (Bottom Nav):** Fondo `#F9F5E9`/95 con `backdrop-blur-md`, borde superior `#E8E1D3`. Ícono y etiqueta activos en `#C11640`; inactivos en `#6E655D`.

---

## 5. Equivalencia para Android (Jetpack Compose)

```kotlin
val FuddiCanvas = Color(0xFFF9F5E9)
val FuddiCanvasAlt = Color(0xFFF2ECE0)
val FuddiSurface = Color(0xFFFFFFFF)
val FuddiBorder = Color(0xFFE8E1D3)
val FuddiCrimson = Color(0xFFC11640)
val FuddiCrimsonPressed = Color(0xFFA31135)
val FuddiForest = Color(0xFF465945)
val FuddiForestPressed = Color(0xFF374736)
val FuddiOchre = Color(0xFFD57713)
val FuddiInk = Color(0xFF1F1A17)
val FuddiMuted = Color(0xFF6E655D)
```

---

## 6. Plan de Transformación Progresiva

### Fase 1 — Vista Cliente (Prioridad actual)
- [x] Tokens CSS base en `src/app/globals.css`
- [x] Modales de acceso cliente (`SimplePhoneLoginModal.tsx`, `ClientLoginModal.tsx`)
- [x] Carrito lateral (`CartSidebar.tsx`)
- [ ] Perfil de tienda y catálogo (`src/app/[username]/StorePageClient.tsx`)
- [ ] Detalle de producto (`ProductDetailSidebar.tsx`)
- [ ] Finalizar pedido / Checkout (`CheckoutContent.tsx`)
- [x] Inicio / Explorar (`src/app/page.tsx`), `Header.tsx` y `BottomNavigation.tsx`
- [ ] Vista pública de pedido (`src/app/o/[orderId]/OrderPublicClient.tsx`)

### Fase 2 — Dashboard de Tienda (Web + Android)
- [ ] Adaptar paneles de pedidos, tarjetas y estados respetando legibilidad operativa y la nueva identidad cálida.

### Fase 3 — Delivery y Admin
- [ ] Alinear vistas de repartidores y herramientas internas con los tokens base.
