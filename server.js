require('dotenv').config({ quiet: true });
const express = require('express');
const path = require('path');
const apiApp = require('./api/index');

const app = express();
const PORT = process.env.PORT || 3000;

// Servir endpoints de la API (artwork, firebase-config, callback, etc.)
app.use(apiApp);

// Servir archivos estáticos del directorio public
app.use(express.static(path.join(__dirname, 'public')));

// Servir index.html para la ruta /callback para que el cliente procese el código PKCE con su code_verifier
app.get('/callback', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Fallback SPA para Express 5
app.use((req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

if (process.env.NODE_ENV !== 'production' && !process.env.VERCEL) {
    app.listen(PORT, () => {
        console.log(`Servidor iniciado en http://localhost:${PORT}`);
    });
}

module.exports = app;


