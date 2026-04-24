# Vercel Mongo Fix

This build stores users, products, payments, and serial requests in MongoDB instead of local JSON.
This prevents accounts and products from disappearing on Vercel.

## Required setup
Set `MONGO_URI` in Vercel environment variables.
Set Brevo environment variables for email.
