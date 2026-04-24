# Vercel Deploy Guide

This build is prepared only for Vercel.

## What was removed
- Vercel-specific files
- Vercel deploy guide
- Vercel blueprint config

## Important note
This app can run on Vercel, but JSON data and uploaded files are not production-persistent on Vercel serverless runtime.
Temporary runtime storage uses `/tmp`.

## Add these Environment Variables in Vercel
- BREVO_API_KEY
- BREVO_FROM_EMAIL
- BREVO_FROM_NAME
- SESSION_SECRET
- ADMIN_USERNAME
- ADMIN_PASSWORD

## Suggested Vercel settings
- Framework Preset: Other
- Build Command: leave default
- Output Directory: leave empty
- Install Command: default

## Emails included
- Register OTP
- Login OTP
- Forgot Password OTP
- Account Created
- Password Changed
- Purchase Submitted
