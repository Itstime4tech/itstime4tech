# Final Setup

This build is already fixed for:
- Vercel
- MongoDB persistence
- Brevo email
- Admin panel
- Tools / bundles separation

## You only need to set these before deploy

1. Open `.env`
2. Fill:
   - `MONGO_URI`
   - `BREVO_API_KEY`
   - `SESSION_SECRET`

## Then deploy on Vercel

Add the same values from `.env` into:
**Vercel → Project → Settings → Environment Variables**

## Why MongoDB is required
Without MongoDB, users/products can disappear on Vercel because local file storage is not persistent there.
