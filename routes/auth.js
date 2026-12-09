const express = require('express');
const bcrypt = require('bcryptjs');
const { findUserByEmail, toPublicUser, updatePasswordHash } = require('../db');
const { getRolePermissions, getExtraAccess, isMessagingExcluded, ROLES } = require('../config/accessMap');

const router = express.Router();

const FAVICON_LINK = `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect x='4' y='4' width='12' height='12' rx='2' fill='%230f1b3d'/%3E%3Crect x='16' y='16' width='12' height='12' rx='2' fill='%232563eb'/%3E%3C/svg%3E">`;

const BRAND_STYLES = `
  body{ margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
    background:#f4f6fb; font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif; }
  .card{ background:#fff; border:1px solid #e7eaf1; border-radius:20px; padding:36px 32px;
    width:340px; text-align:center; box-shadow:0 4px 20px rgba(15,23,42,.06); }
  .brand{ font-weight:800; font-size:19px; color:#0f1b3d; margin-bottom:2px; }
  .brand span{ color:#2563eb; }
  .sub{ color:#6b7280; font-size:13px; margin-bottom:22px; }
  form{ text-align:left; }
  label{ display:block; font-size:12px; font-weight:600; color:#374151; margin:0 0 6px; }
  input{ width:100%; box-sizing:border-box; padding:10px 12px; border:1px solid #d1d5db;
    border-radius:10px; font-family:inherit; font-size:14px; margin-bottom:14px; }
  input:focus{ outline:none; border-color:#2563eb; box-shadow:0 0 0 3px rgba(37,99,235,.15); }
  .pw-wrap{ position:relative; margin-bottom:14px; }
  .pw-wrap input{ margin-bottom:0; padding-right:44px; }
  .eye-btn{
    position:absolute; right:12px; top:50%; transform:translateY(-50%);
    width:28px; height:28px; border:none; background:transparent; cursor:pointer;
    display:flex; align-items:center; justify-content:center; color:#6b7280;
  }
  .eye-btn:hover{ color:#111827; }
  .g-btn{ display:flex; align-items:center; justify-content:center; width:100%;
    padding:11px; border:none; border-radius:10px; background:#0f1b3d; color:#fff;
    font-family:inherit; font-size:14px; font-weight:600; cursor:pointer; }
  .g-btn:hover{ background:#1e293b; }
  .err{ margin-bottom:14px; padding:10px 12px; border-radius:10px; background:#fee2e2; color:#991b1b;
    font-size:12px; line-height:1.4; text-align:left; }
  .ok{ margin-bottom:14px; padding:10px 12px; border-radius:10px; background:#dcfce7; color:#166534;
    font-size:12px; line-height:1.4; text-align:left; }
  .aux-link{ display:block; text-align:center; margin-top:16px; font-size:12.5px; color:#6b7280; text-decoration:none; }
  .aux-link:hover{ color:#2563eb; }
`;

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function loginPage(errorMessage = '', emailValue = '', successMessage = '') {
  const errHtml = errorMessage
    ? `<div class="err">${escapeHtml(errorMessage)}</div>`
    : '';
  const okHtml = successMessage
    ? `<div class="ok">${escapeHtml(successMessage)}</div>`
    : '';
  return `<!DOCTYPE html><html><head><meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Sign in — Antier · Insights</title>
  ${FAVICON_LINK}
  <style>${BRAND_STYLES}</style></head>
  <body>
    <div class="card">
      <div class="brand">Antier <span>·</span> Insights</div>
      <div class="sub">Sign in with your email and password.</div>
      ${okHtml}
      ${errHtml}
      <form method="POST" action="/auth/login" autocomplete="on">
        <label for="email">Email</label>
        <input id="email" name="email" type="email" required value="${escapeHtml(emailValue)}" placeholder="you@antiersolutions.com">
        <label for="password">Password</label>
        <div class="pw-wrap">
          <input id="password" name="password" type="password" required placeholder="••••••••" minlength="6">
          <button id="togglePassword" type="button" class="eye-btn" aria-label="Show password" onclick="togglePasswordVisibility()">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
              <path d="M1.5 12s3.5-7.5 10.5-7.5S22.5 12 22.5 12s-3.5 7.5-10.5 7.5S1.5 12 1.5 12Z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
              <path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>
        </div>
        <button class="g-btn" type="submit">Sign in</button>
      </form>
      <a class="aux-link" href="/auth/change-password">Change password</a>
    </div>
    <script>
      function togglePasswordVisibility(){
        const input = document.getElementById('password');
        const btn = document.getElementById('togglePassword');
        const isPassword = input.type === 'password';
        input.type = isPassword ? 'text' : 'password';
        btn.setAttribute('aria-label', isPassword ? 'Hide password' : 'Show password');
      }
    </script>
  </body></html>`;
}

function changePasswordPage(errorMessage = '', emailValue = '') {
  const errHtml = errorMessage
    ? `<div class="err">${escapeHtml(errorMessage)}</div>`
    : '';
  return `<!DOCTYPE html><html><head><meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Change password — Antier · Insights</title>
  ${FAVICON_LINK}
  <style>${BRAND_STYLES}</style></head>
  <body>
    <div class="card">
      <div class="brand">Antier <span>·</span> Insights</div>
      <div class="sub">Change your password.</div>
      ${errHtml}
      <form method="POST" action="/auth/change-password" autocomplete="off">
        <label for="email">Email</label>
        <input id="email" name="email" type="email" required value="${escapeHtml(emailValue)}" placeholder="you@antiersolutions.com">
        <label for="currentPassword">Current password</label>
        <input id="currentPassword" name="currentPassword" type="password" required placeholder="••••••••" minlength="6">
        <label for="newPassword">New password</label>
        <input id="newPassword" name="newPassword" type="password" required placeholder="At least 8 characters" minlength="8">
        <label for="confirmPassword">Confirm new password</label>
        <input id="confirmPassword" name="confirmPassword" type="password" required placeholder="Repeat new password" minlength="8">
        <button class="g-btn" type="submit">Change password</button>
      </form>
      <a class="aux-link" href="/auth/login">Back to sign in</a>
    </div>
  </body></html>`;
}

router.get('/login', (req, res) => {
  if (req.session && req.session.user) return res.redirect('/');
  const error = typeof req.query.error === 'string' ? req.query.error : '';
  const success = typeof req.query.success === 'string' ? req.query.success : '';
  res.send(loginPage(error, '', success));
});

router.get('/change-password', (req, res) => {
  res.send(changePasswordPage());
});

router.post('/change-password', async (req, res) => {
  try {
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    const currentPassword = String((req.body && req.body.currentPassword) || '');
    const newPassword = String((req.body && req.body.newPassword) || '');
    const confirmPassword = String((req.body && req.body.confirmPassword) || '');

    if (!email || !currentPassword || !newPassword || !confirmPassword) {
      return res.status(400).send(changePasswordPage('All fields are required.', email));
    }
    if (newPassword.length < 8) {
      return res.status(400).send(changePasswordPage('New password must be at least 8 characters.', email));
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).send(changePasswordPage('New password and confirmation do not match.', email));
    }

    const row = await findUserByEmail(email);
    // Same generic message whether the email doesn't exist or the current password is
    // wrong — avoids confirming to an attacker which emails have accounts.
    const invalidMsg = 'Email or current password is incorrect.';
    if (!row || !row.is_active) {
      return res.status(401).send(changePasswordPage(invalidMsg, email));
    }
    const ok = await bcrypt.compare(currentPassword, row.password_hash);
    if (!ok) {
      return res.status(401).send(changePasswordPage(invalidMsg, email));
    }

    const newHash = await bcrypt.hash(newPassword, 10);
    await updatePasswordHash(row.id, newHash);

    return res.redirect('/auth/login?success=' + encodeURIComponent('Password updated — sign in with your new password.'));
  } catch (err) {
    console.error('change-password failed:', err);
    return res.status(500).send(changePasswordPage('Something went wrong. Please try again.'));
  }
});

router.post('/login', async (req, res) => {
  try {
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    const password = String((req.body && req.body.password) || '');

    if (!email || !password) {
      return res.status(400).send(loginPage('Email and password are required.', email));
    }

    const row = await findUserByEmail(email);
    if (!row || !row.is_active) {
      return res.status(401).send(loginPage('Invalid email or password.', email));
    }

    const ok = await bcrypt.compare(password, row.password_hash);
    if (!ok) {
      return res.status(401).send(loginPage('Invalid email or password.', email));
    }

    if (row.role !== 'custom' && !ROLES[row.role]) {
      return res.status(403).send(loginPage('Your account role is not configured. Contact IT.', email));
    }

    const publicUser = toPublicUser(row);
    req.session.regenerate((err) => {
      if (err) {
        console.error('session regenerate failed:', err);
        return res.status(500).send(loginPage('Could not create a login session. Please try again.', email));
      }
      req.session.user = publicUser;
      req.session.save((saveErr) => {
        if (saveErr) {
          console.error('session save failed:', saveErr);
          return res.status(500).send(loginPage('Could not create a login session. Please try again.', email));
        }
        return res.redirect('/');
      });
    });
  } catch (err) {
    console.error('login failed:', err);
    return res.status(500).send(loginPage('Something went wrong. Please try again.'));
  }
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/auth/login'));
});

router.get('/me', (req, res) => {
  const user = req.session && req.session.user;
  if (!user) return res.status(401).json({ authenticated: false });

  const role = getRolePermissions(user);
  const extra = getExtraAccess(user.email);
  let tabs = Array.from(new Set([...role.tabs, ...extra.tabs]));
  if (isMessagingExcluded(user.email)) tabs = tabs.filter(t => t !== 'messages');
  const impersonator = req.session.impersonatorUser;
  res.json({
    authenticated: true,
    id: user.id,
    email: user.email,
    name: user.name,
    role: role.roleName,
    tabs,
    impersonating: !!impersonator,
    impersonatorName: impersonator ? impersonator.name : null
  });
});

module.exports = router;
