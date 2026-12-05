# מסלולים · שני ניסנבוים

דפי הצעת המסלולים ללקוחות. האתר רץ על **Vercel**, והתוכן, הקישורים והתמונות שמורים ב-**Cloudflare** (D1 + R2, מאז דצמבר 2026; קודם ב-Supabase).

- אתר: https://packages.shanissinboiem.com
- ניהול: https://maslulim-admin.ccon-app.workers.dev/admin/ (גם packages.shanissinboiem.com/admin מפנה לשם)

## איך זה עובד

| מה | איפה |
|---|---|
| טקסטים, מחירים, מסלולים (עברית + אנגלית) | Cloudflare D1 · מסד **maslulim** · טבלאות `offer_pages` (דף לכל הצעה) ו-`offer_site` (תוכן משותף: אודות, תהליך, גלריה, פרטי קשר) |
| קישורים אישיים ללקוחות + תוקף + מעקב צפיות | טבלה `offer_links` |
| גרסאות קודמות (נשמרות אוטומטית בכל שמירה) | טבלה `offer_history` |
| תמונות | Cloudflare R2 · bucket `maslulim-media`, מוגשות בכתובת `packages.shanissinboiem.com/media/...` |
| מי מורשה לנהל | טבלה `offer_admins` (לפי אימייל) |
| הקוד | הריפו הזה. כל push לענף `main` מתעדכן אוטומטית באתר (Vercel). ה-Workers ב-`cloudflare/` מתעדכנים ב-`npm run deploy:api` / `deploy:admin` |

קישור ללקוח נראה כך: `https://packages.shanissinboiem.com/<כתובת-הדף>?k=<קוד>`.
השרת (`api/page.js`) בודק את הקוד מול ה-Worker `maslulim-api` (`/v1/offer`). קישור שפג תוקפו או בוטל מציג את מסך "תוקף הקישור הסתיים" עם כפתור לוואטסאפ, ותוכן ההצעה לא נשלח בכלל.
פתיחה על ידי תצוגה מקדימה של וואטסאפ לא נספרת כצפייה.

## מבנה הקוד

```
api/page.js            עמוד הצעה (נבנה בשרת מהנתונים של maslulim-api)
api/keepalive.js       פינג יומי ל-Supabase של SND (עד שגם הוא יעבור)
public/lib/render.js   בונה את ה-HTML של הדף (משותף לשרת ולתצוגה המקדימה בניהול)
public/assets/         העיצוב והסקריפט של הדף (זהים לדפים המקוריים)
public/admin/          ממשק הניהול (מוגש על ידי maslulim-admin)
cloudflare/api/        Worker ציבורי: נתוני דף לפי קישור (/v1/offer) ותמונות (/media)
cloudflare/admin/      Worker הניהול, מאחורי Cloudflare Access (/admin/ + /api)
cloudflare/migrations/ מבנה מסד הנתונים ב-D1
supabase/migrations/   המבנה הקודם ב-Supabase (היסטוריה)
seed/                  התוכן כפי שהועבר מהקבצים המקוריים
legacy/                הקבצים המקוריים (ארכיון)
```

## הגדרות

- **כניסה לניהול:** Cloudflare Access (Zero Trust) עומד לפני ה-Worker `maslulim-admin`. בכניסה מזינים אימייל ומקבלים קוד חד-פעמי. רק מי שנמצא ב-`offer_admins` רואה נתונים, ואת הרשימה מנהלים בלשונית "משתמשים" בניהול.
- ב-`cloudflare/admin/wrangler.jsonc`: `ACCESS_TEAM_DOMAIN` ו-`ACCESS_AUD` מאפליקציית ה-Access של ה-Worker. בלעדיהם הניהול חסום לגמרי.
- ב-Vercel אין צורך במשתני סביבה. `OFFER_API_URL` אופציונלי (ברירת מחדל `https://maslulim-api.ccon-app.workers.dev`).
