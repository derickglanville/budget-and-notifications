# Deploying to GitHub Pages + Firebase Firestore

This repository is pre-configured with `.gitignore`, `firestore.rules`, and `.github/workflows/deploy-pages.yml` so **zero private financial files, SQLite databases, backups, PDFs, or credentials** are ever published to GitHub Pages.

## 1. Create GitHub Repository (`derickglanville`)
1. On GitHub (signed in as `derickglanville` / `dglanville@gmail.com`), create a repository named **`budget-and-notifications`** (Public or Private with Pages enabled).
2. Push this local repository from the project folder:
   ```powershell
   git remote add origin https://github.com/derickglanville/budget-and-notifications.git
   git push -u origin master
   ```
   *(If your GitHub repo uses `main`, run `git branch -M main` before pushing.)*

## 2. Enable GitHub Pages & Firebase Variables
1. In your GitHub repo: **Settings → Pages → Build and deployment → Source**, choose **GitHub Actions**.
2. In **Settings → Secrets and variables → Actions → Variables**, add the public Web App values from Firebase Console (`glanville-issue-tracker` → Project Settings → Your Apps):
   - `VITE_FIREBASE_API_KEY`
   - `VITE_FIREBASE_AUTH_DOMAIN` (`glanville-issue-tracker.firebaseapp.com`)
   - `VITE_FIREBASE_PROJECT_ID` (`glanville-issue-tracker`)
   - `VITE_FIREBASE_STORAGE_BUCKET` (`glanville-issue-tracker.firebasestorage.app`)
   - `VITE_FIREBASE_MESSAGING_SENDER_ID`
   - `VITE_FIREBASE_APP_ID`
   *(Optional: if you skip setting these variables, you can also paste the `firebaseConfig` snippet directly inside the app's **Cloud / Firebase** screen on each device.)*

## 3. Deploy Firestore Security Rules & Sync
1. Ensure Firebase Authentication has **Google** (and/or **Email/Password**) enabled in Firebase Console for `dglanville@gmail.com`, `patrick.glanville@gmail.com`, and `theodore.glanville@gmail.com`.
2. Publish `firestore.rules` in Firebase Console → Firestore Database → Rules.
3. On your home PC (`http://localhost:3001`), open **Data Store & Backups → Cloud / Firebase**, sign in, and click **Push Local SQLite → Firestore** whenever you want to push local SQLite edits to the cloud.
4. Away from home on iPad or iPhone, open:
   **`https://derickglanville.github.io/budget-and-notifications/`**
   and sign in to view and edit live Firestore data.
