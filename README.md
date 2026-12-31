# Tune Tracker 🎧

Plataforma analítica e interactiva para visualizar, profundizar y descubrir estadísticas reales de tu biblioteca musical, unificando el historial completo de **Spotify (2019–2025)**, **Tidal (2025–2026)** y registros en tiempo real de **Last.fm**, con persistencia en la nube PostgreSQL (**Supabase**) e integración directa con **Molva**.

🌐 **Demo en vivo:** [tune-tracker-pro.vercel.app](https://tune-tracker-pro.vercel.app)

---

## 🚀 Características Principales

### 1. Inicio, Tops & Catálogo Unificado
- **Métricas Globales**: Streams totales, horas acumuladas de reproducción, promedio diario de canciones, conteo de artistas únicos y álbumes.
- **Top Rankings**: Filtros por canciones, artistas, álbumes y reproducciones recientes con paginación configurable (Top 25, 50, 100, 200 o catálogo completo).
- **Selector de Periodos Rápido y Avanzado**:
  - **⚡ Rápido**: *Este mes*, *Últimas 4 semanas*, *Este año* o *Histórico Total*.
  - **⚙️ Avanzado**: Eras musicales (*Era Spotify 2019-2025*, *Era Tidal 2025-2026*, *Era Streaming 2025-Hoy*), desglose por año/mes y rangos de fechas personalizados.
- **Búsqueda en Tiempo Real**: Filtrado reactivo e instantáneo sobre cualquier vista activa.

### 2. Comparador de Periodos
- Análisis comparativo entre periodos (ej. este mes vs. mes anterior, o año contra año).
- Cálculo automático de variación porcentual en **streams** y **horas escuchadas**.
- Mapeo de movimientos en el ranking: artistas que subieron de posición, nuevos ingresos y descensos.

### 3. Curador de Playlists Semestrales & Molva (Modo Administrador)
- Selección guiada de temas equilibrados para ciclos semestrales:
  - **1ra Mitad**: 1 de Enero — 20 de Mayo.
  - **2da Mitad**: 1 de Junio — 20 de Noviembre.
- Gestión de borradores por ciclo, bloqueo de duplicados entre semestres, banco de suplentes interactivo, descarte y sustitución rápida.
- Publicación y sincronización directa con **Molva** mediante **Supabase**, además de exportación a **Spotify**, **YouTube Music** o copia al portapapeles.

### 4. Perfil & Gamificación
- **Perfil Personalizable**: Vista de perfil con foto, nombre editable y resumen de eras musicales.
- **Nivel de Oyente (XP)**: Sistema de rangos dinámicos según tiempo y canciones reproducidas.
- **Racha Diaria**: Conteo diario de actividad con medallero por hitos (3, 7, 14, 30, 60 y 100 días).
- **Reto Musical Diario**: Desafíos generados por día con opción de reroll diario.
- **Hitos de Artistas (+100)**: Celebración visual con confetti y alertas cuando un artista supera el centenar de reproducciones.

### 5. Análisis, Historial y Gestor de Streams
- **Cápsula del Tiempo**: Consulta qué escuchabas en este mismo mes a lo largo de los años registrados.
- **Hábitos y Horarios Pico**: Momentos más activos del día, horas pico de reproducción y días de la semana con mayor volumen de escuchas.
- **Gestor de Streams (Era Tidal / Personalizado)**: Ajuste manual y desglose por años para mantener el conteo histórico unificado.

### 6. Exportación y Utilidades
- **Exportación en CSV y JSON**: Descarga tu top actual con metadatos completos y estructura adaptada al tipo de contenido.
- **PWA (Progressive Web App)**: Instalable como app de escritorio o móvil con soporte offline y Service Worker con actualización automática.

---

## 🛠️ Tecnologías

- **Frontend**: HTML5, Vanilla JavaScript (ES6+), CSS3 personalizado (tema Obsidian Dark), Bootstrap 5, FontAwesome 6, Canvas Confetti.
- **Backend / Servidor**: Node.js, Express 5 (desplegado como Serverless Function en Vercel).
- **APIs & Datos**: Spotify Web API (OAuth PKCE), Last.fm AudioScrobbler API, Supabase REST API (PostgreSQL + RLS).

---

## 📦 Instalación y Uso Local

1. **Clonar el repositorio**:
   ```bash
   git clone https://github.com/Vrak23/Tune-Tracker.git
   cd Tune-Tracker
   ```

2. **Instalar dependencias**:
   ```bash
   npm install
   ```

3. **Configurar variables de entorno**:
   Copia `.env.example` a `.env` y completa las credenciales necesarias:
   ```env
   LASTFM_API_KEY=tu_api_key
   LASTFM_SHARED_SECRET=tu_shared_secret
   APP_BASE_URL=http://localhost:3000
   LASTFM_OWNER_USER=tu_usuario_lastfm
   ```

4. **Ejecutar servidor**:
   ```bash
   npm start
   ```

5. **Abrir en el navegador**:
   Visita `http://localhost:3000`

### Inicio de sesión con Last.fm

El inicio de sesión con Last.fm usa OAuth y requiere `LASTFM_SHARED_SECRET` configurado únicamente en el servidor (nunca en el frontend ni en el repositorio). En despliegue, configura `APP_BASE_URL` con el origen público de la aplicación (por ejemplo `https://tune-tracker-pro.vercel.app`) y la URL de callback en Last.fm como `https://tune-tracker-pro.vercel.app/api/lastfm/callback`.

---

## 📄 Licencia

ISC
