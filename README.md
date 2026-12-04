# CHA-BAGAN OPS AI — Starter

Starter scaffold: React + Vite + Tailwind CSS frontend, Node.js + Express backend, Neon PostgreSQL.

## Requirements
- Node.js 22+ (recommended for current Gemini SDK later)
- npm
- Neon account and a PostgreSQL connection string

## Windows PowerShell setup
Open PowerShell in the extracted project folder.

### Backend
```powershell
cd backend
Copy-Item .env.example .env
npm install
npm run dev
```
Edit `backend/.env` and put your Neon connection string in `DATABASE_URL`.

### Frontend (new terminal)
```powershell
cd frontend
npm install
npm run dev
```
Open the Vite URL shown in terminal (usually http://localhost:5173).

### Test backend
Open http://localhost:5000/api/health
Open http://localhost:5000/api/db-check

## Notes
- Keep secrets only in `backend/.env`; never place Neon credentials in frontend variables.
- `.env` is ignored by Git.
- This is a scaffold; incident, SLO, authentication, telemetry, and Gemini workflows are not implemented yet.
