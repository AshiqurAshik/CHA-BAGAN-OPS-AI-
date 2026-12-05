import "dotenv/config";
import { neon } from "@neondatabase/serverless";

function createMissingDbProxy() {
  const err = () => new Error("DATABASE_URL is missing. Add DATABASE_URL in Vercel Project Settings -> Environment Variables (or backend/.env locally).");
  const fn = async () => {
    throw err();
  };
  fn.query = async () => {
    throw err();
  };
  return fn;
}

export const sql = process.env.DATABASE_URL
  ? neon(process.env.DATABASE_URL)
  : createMissingDbProxy();
