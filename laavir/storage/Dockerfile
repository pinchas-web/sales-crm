# רכיב הקבצים של Supabase (storage-api), בגרסה נעולה. המפתחות נגזרים מהסוד בהפעלה.
FROM supabase/storage-api:v1.106.5@sha256:6005c958bc82c9eb207247eb3075bb2d31dc0995da23494f884cb90f7b7d85b9
COPY keys.mjs /laavir/keys.mjs
CMD ["sh", "-c", "eval \"$(node /laavir/keys.mjs)\" && exec node dist/start/server.js"]
