# דיוור במייל: איך זה עובד ואיך מחברים

## מה יש

לשונית **שיווק ← דיוור** (מנהל וניהול משרד):

| | |
|---|---|
| **דיוור חדש** | נושא, שורת תקציר ותוכן. תצוגה מקדימה חיה, בדיוק כמו שיגיע. |
| **למי** | לקוחות (אפשר לסנן לפי מוצר שנקנה), לידים (לפי סטטוס או מוצר שהתעניינו בו), רשימת תפוצה מיובאת. ספירה חיה של הנמענים. |
| **מייל בדיקה** | עד 5 כתובות, עם "[בדיקה]" בנושא. |
| **שליחה** | מנהל בלבד. אישור עם מספר הנמענים. נשלח במנות של 25, והמסך צריך להישאר פתוח (כדקה לכל 500). אפשר להשהות ולהמשיך. |
| **דוח** | נשלחו, נמסרו, פתחו, הקליקו, הסירו את עצמם, כתובות לא קיימות, סימנו ספאם. |
| **רשימות והסרות** | ייבוא רשימה (הדבקה מאקסל) עם מקור ההסכמה, ורשימת הסרה. |

**כתיבת תוכן:** שורה ריקה = פסקה. `**מודגש**`. `[טקסט](https://...)` = קישור. `[[טקסט | https://...]]` בשורה לבד = כפתור. `{{שם}}` = שם פרטי.

**מה המערכת עושה לבד (חוק הספאם ו-Gmail):**
- מוסיפה "פרסומת:" בתחילת הנושא.
- מוסיפה קישור הסרה בכל מייל, וגם "הסרה בלחיצה אחת" שמופיעה ב-Gmail ליד שם השולח.
- מי שהסיר את עצמו, שכתובתו לא קיימת או שסימן ספאם, לא יקבל אף דיוור יותר, מאף רשימה. מנהל לא יכול להחזיר אותו (רק מי שנוסף ידנית).
- מי שהסיר את עצמו: נרשמת פעילות בתיק הליד.

## חיבור: מה פנחס עושה (פעם אחת, בערך שעה)

### 1. מסד הנתונים (2 דקות)
Supabase ← SQL Editor ← New Query ← מדביקים את כל התוכן של `supabase/migrations/2026-11-24_email_marketing.sql` ← Run.
בטוח להריץ שוב, ולא נוגע בשום טבלה קיימת.

### 2. חשבון Amazon (15 דקות)
1. נכנסים ל-aws.amazon.com ← Create account (צריך כרטיס אשראי; עלות צפויה: בערך 1$ לכל 10,000 מיילים).
2. בחיפוש למעלה: **SES** (Simple Email Service). בפינה הימנית העליונה בוחרים אזור: **Europe (Frankfurt) eu-central-1**.
3. **Identities ← Create identity ← Domain** ← `pinchashorvitz.co.il`. מסמנים **Easy DKIM** (RSA 2048) ו-**Use a custom MAIL FROM domain** עם `mail.pinchashorvitz.co.il`.
4. Amazon מציגה רשומות DNS (3 רשומות CNAME של DKIM, ועוד MX ו-TXT של ה-MAIL FROM). **עוצרים כאן — שלב 3.**

### 3. DNS של האתר (10 דקות, איפה שמנהלים את הדומיין)
1. מוסיפים את כל הרשומות ש-Amazon הציגה, בדיוק כמו שהן.
2. מוסיפים רשומת DMARC (אם אין כבר): סוג `TXT`, שם `_dmarc`, ערך `v=DMARC1; p=none; rua=mailto:pinchasnlp@gmail.com`
3. **לא נוגעים** ברשומות ה-MX הקיימות של הדומיין (הן של תיבת המייל הרגילה).
4. אחרי עד שעה, ב-SES הסטטוס של הדומיין יהפוך ל-**Verified**.

### 4. יציאה מ"ארגז החול" (5 דקות, ואז מחכים יום)
חשבון חדש יכול לשלוח רק לכתובות מאומתות. SES ← **Account dashboard ← Request production access**:
- Mail type: **Marketing**
- Website: `https://pinchashorvitz.co.il`
- Use case (באנגלית, אפשר להעתיק):
  > Newsletter to our existing customers (about 150) and later to our opt-in mailing list (about 3,000), roughly 2–4 times a month. Every email has a one-click unsubscribe link and List-Unsubscribe headers. Bounces and complaints are received through SNS and those addresses are suppressed automatically and permanently.

### 5. פרטי SMTP (3 דקות)
SES ← **SMTP settings ← Create SMTP credentials** ← Create. שומרים את **SMTP user name** ואת **SMTP password** (מוצגים פעם אחת).

### 6. מדידה והגנה על המוניטין (10 דקות)
1. SES ← **Configuration sets ← Create set** ← שם: `crm-marketing`.
2. בתוך ה-set ← **Event destinations ← Add destination** ← מסמנים **Deliveries, Hard bounces, Complaints, Opens, Clicks** ← יעד: **Amazon SNS** ← Create SNS topic בשם `ses-events`.
3. בחיפוש: **SNS ← Topics ← ses-events ← Create subscription** ← Protocol: **HTTPS** ← Endpoint: הכתובת שמופיעה ב-CRM (שלב 8). המנוי מאושר לבד.

### 7. משתני סביבה ב-Vercel
Vercel ← הפרויקט ← Settings ← Environment Variables (בשני הפרויקטים: sales-crm ו-crm-app). אחרי הוספה: Redeploy.

| משתנה | ערך |
|---|---|
| `SES_SMTP_HOST` | `email-smtp.eu-central-1.amazonaws.com` |
| `SES_SMTP_USER` / `SES_SMTP_PASS` | משלב 5 |
| `MARKETING_FROM_EMAIL` | הכתובת השולחת, למשל `news@pinchashorvitz.co.il` (לא צריך תיבה אמיתית) |
| `MARKETING_FROM_NAME` | לא חובה. ברירת מחדל: `פנחס הורביץ` |
| `MARKETING_REPLY_TO` | לאן יגיעו תשובות, למשל `pinchasnlp@gmail.com` |
| `MARKETING_SENDER_CONTACT` | **החוק מחייב:** כתובת או טלפון לתחתית המייל |
| `SES_CONFIGURATION_SET` | `crm-marketing` |
| `APP_URL` | כתובת ה-CRM, למשל `https://sales-crm-seven-drab.vercel.app` (לקישורי ההסרה ולוגו) |

### 8. כתובת ה-webhook
ב-CRM, אחרי שלב 7: **שיווק ← דיוור ← הגדרות חיבור ל-Amazon** (בתחתית, מנהל בלבד) ← העתקה. מדביקים אותה כ-Endpoint בשלב 6.3. הכתובת כוללת מפתח סודי — לא לשתף.

### 9. בדיקה ראשונה
1. דיוור חדש ← שולחים מייל בדיקה לעצמך (Gmail וגם תיבה נוספת). בודקים בטלפון.
2. לוחצים על "להסרה מרשימת התפוצה" במייל הבדיקה ← מאשרים ← רשימות והסרות: הכתובת מופיעה. (החזרה: רק אם נוספה ידנית, אז לבדיקה כדאי להשתמש בכתובת משנית.)
3. דיוור ראשון אמיתי: ללקוחות (כ-150).

## חימום: איך עוברים מ-150 ל-3,000
מוניטין של שולח חדש נבנה בהדרגה. אם שולחים מיד ל-3,000 שחלקם לא שמעו ממך זמן רב, יותר מיילים ייפלו לספאם.

| שבוע | למי |
|---|---|
| 1–2 | לקוחות (150), פעם בשבוע |
| 3 | + 500 מהרשימה הגדולה, אלה שנרשמו לאחרונה |
| 4 | + עוד 1,000 |
| 5 | כל הרשימה |

לפני הייבוא של ה-3,000: לבדוק מאיפה הגיעו ושנתנו הסכמה. מי שלא, מקבל קודם מייל אחד שמבקש אישור.

סימני אזהרה בדוח: יותר מ-2% כתובות לא קיימות, או יותר מ-0.1% סימני ספאם ← עוצרים ומנקים את הרשימה (Amazon משעה חשבונות מעל 0.5% ספאם).

## איך זה בנוי (למפתחים)
- **שרת:** `api/_lib/emailHandler.ts`, מוגש דרך `/api/marketing-generate?route=email` (כדי לא לעבור את מגבלת 12 הפונקציות של Vercel Hobby).
- **תבנית:** `api/_lib/emailTemplate.ts`. קובץ טהור, משותף לשרת ולתצוגה המקדימה.
- **Amazon:** `api/_lib/emailSes.ts`. שליחה ב-SMTP (nodemailer), קישורי הסרה חתומים ב-HMAC, אימות חתימת SNS.
- **טבלאות:** `email_campaigns`, `email_sends`, `email_subscribers`, `email_suppressions`. RLS פעיל, גישה רק מהשרת.
- **מניעת כפילויות:** כל נמען נשמר כשורה בתור; כל מנה "תופסת" רק שורות שעדיין בתור. מה שנתקע באמצע שליחה מסומן "לא ידוע" ולא נשלח שוב.
- **בדיקות:** `tests/email.test.ts`.
