# QR Capsule

QR Capsule is a full-stack MERN-style application for creating, organizing, sharing,
and analyzing files, text, and links through QR codes.

## Requirements

- Node.js 20 or newer
- MongoDB running locally, or a MongoDB Atlas connection string
- Optional: an OpenAI API key for AI features

## Local setup

1. Install dependencies:

   ```powershell
   npm run install:all
   ```

2. Copy `backend/.env.example` to `backend/.env` and configure it.
   The default local MongoDB connection is `mongodb://127.0.0.1:27017/qr-capsule`.

3. Build the frontend and start the server:

   ```powershell
   npm run build
   npm start
   ```

The application is available at `http://127.0.0.1:8000`.

## Development

Start the backend:

```powershell
npm run dev
```

Start the Vite frontend separately:

```powershell
npm run dev:frontend
```

The Vite development server uses `http://localhost:5173`.

## Validation

Run syntax and frontend production-build checks:

```powershell
npm run check
```
