async function api(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(options.headers || {})
    },
    ...options
  });
  const contentType = res.headers.get('content-type') || '';
  let data = {};
  if (contentType.includes('application/json')) {
    data = await res.json().catch(() => ({}));
  } else {
    const text = await res.text().catch(() => '');
    data = { error: text || 'Request failed' };
  }
  if (!res.ok) throw new Error(data.error || data.message || `Request failed with status ${res.status}`);
  return data;
}

const state = { session: null, settings: null, adminData: null, admin: false };

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

async function loadSettings() {
  if (state.settings) return state.settings;
  state.settings = await api('/api/settings');
  document.querySelectorAll('[data-brand]').forEach(el => el.textContent = state.settings.brand);
  document.querySelectorAll('[data-logo]').forEach(el => el.src = state.settings.logo);
  document.querySelectorAll('[data-upi]').forEach(el => el.textContent = state.settings.upi || state.settings.payment_upi || '');
  document.querySelectorAll('[data-qr]').forEach(el => el.src = state.settings.qrImage || state.settings.payment_qr || '/assets/payment.png');
  return state.settings;
}

async function loadSession() {
  const data = await api('/api/session');
  state.session = data.user;
  state.admin = !!data.admin;
  const logged = !!state.session;
  document.querySelectorAll('[data-auth="logged-out"]').forEach(el => el.classList.toggle('hidden', logged));
  document.querySelectorAll('[data-auth="logged-in"]').forEach(el => el.classList.toggle('hidden', !logged));
  document.querySelectorAll('[data-auth="admin"]').forEach(el => el.classList.toggle('hidden', !state.admin));
  document.querySelectorAll('[data-username]').forEach(el => el.textContent = logged ? state.session.username : 'guest');
  return state.session;
}

function productCard(item, buyText = 'Buy Now') {
  const typeLabel = (() => { const t = String(item.type || '').trim().toLowerCase(); return t === 'course' ? 'course' : (t === 'bundle' ? 'bundle' : 'tools'); })();
  return `
    <article class="product-card magnetic-card glow-hover">
      <img src="${item.image || '/assets/bg.jpg'}" alt="${escapeHtml(item.title)}">
      <div class="product-body">
        <div class="product-type">${escapeHtml(typeLabel)}</div>
        <h3>${escapeHtml(item.title)}</h3>
        <p>${escapeHtml(item.description || '')}</p>
        <div class="price">₹${item.price}</div>
        <div class="row">
          <button class="btn" onclick="viewProduct(${item.id})">View Details</button>
          <button class="btn-ghost" onclick="goCheckout(${item.id})">${buyText}</button>
        </div>
      </div>
    </article>`;
}

async function renderProducts(type, targetId) {
  const el = document.getElementById(targetId);
  if (!el) return;
  const items = await api(`/api/products?type=${type}`);
  if (!items.length) {
    el.innerHTML = `<div class="empty">No ${type} items are available right now.</div>`;
    return;
  }
  el.innerHTML = items.map(item => productCard(item, type === 'bundle' ? 'Get Bundle' : 'Buy Now')).join('');
}

window.goCheckout = async function(id) {
  const user = state.session || await loadSession();
  if (!user) return location.href = '/login.html';
  localStorage.setItem('selectedProductId', String(id));
  location.href = '/checkout.html';
};

window.viewProduct = function(id) {
  localStorage.setItem('selectedProductId', String(id));
  location.href = '/course-detail.html';
};

async function setupHome() {
  await renderProducts('course', 'homeCourses');
  await renderToolsFallback();
  if (typeof renderBundlesSection === 'function') await renderBundlesSection();
}

function bindLogout() {
  document.querySelectorAll('[data-logout]').forEach(btn => {
    btn.onclick = async () => {
      if(state.admin){
  await api('/api/admin/logout', { method: 'POST' });
}else{
  await api('/api/logout', { method: 'POST' });
}
      localStorage.removeItem('selectedProductId');
      location.href = '/index.html';
    };
  });
}

function showAuthForm(name) {
  const forms = {
    login: document.getElementById('loginForm'),
    register: document.getElementById('registerForm'),
    otp: document.getElementById('otpVerifyForm')
  };
  Object.values(forms).forEach(form => form && form.classList.add('hidden'));
  if (name === 'login' && forms.login) forms.login.classList.remove('hidden');
  if (name === 'register' && forms.register) forms.register.classList.remove('hidden');
  if (name === 'otp' && forms.otp) forms.otp.classList.remove('hidden');
}

async function setupLogin() {
  const loginForm = document.getElementById('loginForm');
  const registerForm = document.getElementById('registerForm');
  const forgotLookupForm = document.getElementById('forgotLookupForm');
  const forgotResetForm = document.getElementById('forgotResetForm');
  const otpVerifyForm = document.getElementById('otpVerifyForm');
  const msg = document.getElementById('authMessage');
  const logged = state.session || await loadSession();
  if (!loginForm || !registerForm) return;
  if (logged) {
    location.href = '/dashboard.html';
    return;
  }

  const setMsg = (text, ok = false) => {
    msg.textContent = text;
    msg.classList.toggle('success-notice', ok);
  };

  const setFieldStatus = (id, text, ok = false) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('ok', ok);
    el.classList.toggle('bad', !ok && !!text);
  };

  const registerValidationState = {
    email: { ok: false, value: '' },
    mobile: { ok: false, value: '' },
    username: { ok: false, value: '' }
  };

  const resetRegisterValidation = (field) => {
    if (!registerValidationState[field]) return;
    registerValidationState[field] = { ok: false, value: '' };
  };

  let pendingLoginUsername = '';
  let registerPendingEmail = '';
  const updateLoginOtpInfo = (data) => {
    const info = document.getElementById('loginOtpInfo');
    if (!info) return;
    const mask = data?.email_mask ? ` to ${data.email_mask}` : '';
    const exp = data?.expires_in_seconds ? ` It expires in ${data.expires_in_seconds} seconds.` : '';
    info.textContent = `A login OTP was sent${mask}.${exp}`;
  };


  const otpDevInfo = document.getElementById('otpDevInfo');

  const validateField = async (field, value, statusId) => {
    try {
      const data = await api('/api/register/validate-field', { method: 'POST', body: JSON.stringify({ field, value }) });
      setFieldStatus(statusId, data.message, true);
      registerValidationState[field] = { ok: true, value };
      return true;
    } catch (err) {
      setFieldStatus(statusId, err.message, false);
      registerValidationState[field] = { ok: false, value: '' };
      return false;
    }
  };

  document.getElementById('showRegister')?.addEventListener('click', () => {
    showAuthForm('register');
    setMsg('Create your account and use email OTP for secure password recovery.');
  });
  document.getElementById('resendLoginOtp')?.addEventListener('click', async () => {
    try {
      if (!pendingLoginUsername) throw new Error('Login session expired. Please start again.');
      const data = await api('/api/login/resend-otp', { method: 'POST', body: JSON.stringify({ username: pendingLoginUsername }) });
      updateLoginOtpInfo(data);
      setMsg('A fresh login OTP was sent to your email.', true);
    } catch (err) {
      setMsg(err.message);
    }
  });
  document.getElementById('showLogin')?.addEventListener('click', () => {
    showAuthForm('login');
    setMsg('Secure login, registration, and email-OTP password recovery are available here.');
  });
  document.getElementById('showForgot')?.addEventListener('click', (e) => { e.preventDefault(); location.href = '/forgot.html'; });
  document.getElementById('backToRegister')?.addEventListener('click', () => { showAuthForm('register'); setMsg('Update your details and request fresh OTP codes if needed.'); });
  document.getElementById('resendOtp')?.addEventListener('click', async () => {
    try {
      const data = await api('/api/register/otp/resend', { method: 'POST', body: JSON.stringify({ channel: 'email' }) });
      document.getElementById('otpInfo').textContent = `A fresh email OTP was sent to ${data.email_mask}.`;
      setMsg('A fresh OTP was sent to your email. Please check your inbox.', true);
    } catch (err) {
      setMsg(err.message);
    }
  });
  document.getElementById('heroGoLogin')?.addEventListener('click', () => showAuthForm('login'));
  document.getElementById('heroGoRegister')?.addEventListener('click', () => showAuthForm('register'));
  document.getElementById('validateEmail')?.addEventListener('click', async () => {
    await validateField('email', document.getElementById('regEmail').value.trim(), 'emailStatus');
  });
  document.getElementById('validateMobile')?.addEventListener('click', async () => {
    await validateField('mobile', document.getElementById('regMobile').value.trim(), 'mobileStatus');
  });
  document.getElementById('validateUsername')?.addEventListener('click', async () => {
    await validateField('username', document.getElementById('regUser').value.trim(), 'usernameStatus');
  });

  document.getElementById('regEmail')?.addEventListener('input', () => {
    resetRegisterValidation('email');
    setFieldStatus('emailStatus', '', false);
  });
  document.getElementById('regMobile')?.addEventListener('input', () => {
    resetRegisterValidation('mobile');
    setFieldStatus('mobileStatus', '', false);
  });
  document.getElementById('regUser')?.addEventListener('input', () => {
    resetRegisterValidation('username');
    setFieldStatus('usernameStatus', '', false);
  });

  try {
    const pending = await api('/api/register/otp/status');
    if (pending.pending) {
      document.getElementById('otpInfo').textContent = `Continue verification for ${pending.email_mask}.`;
      registerPendingEmail = pending.email || registerPendingEmail;
      showAuthForm('otp');
      setMsg(`Pending verification found. Delivery mode: ${pending.email_mode}.`, true);
    }
  } catch (_err) {}

  loginForm.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const username = document.getElementById('loginUser').value.trim();
      const password = document.getElementById('loginPass').value;
      const data = await api('/api/login/send-otp', { method: 'POST', body: JSON.stringify({ username, password }) });
      pendingLoginUsername = username;
      sessionStorage.setItem('pendingLoginUsername', username);
      sessionStorage.setItem('pendingLoginEmailMask', data.email_mask || '');
      location.href = '/login-otp.html';
    } catch (err) {
      setMsg(err.message);
    }
  };


  registerForm.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const payload = {
        name: document.getElementById('regName').value.trim(),
        mobile: document.getElementById('regMobile').value.trim(),
        email: document.getElementById('regEmail').value.trim(),
        gender: document.getElementById('regGender').value,
        username: document.getElementById('regUser').value.trim(),
        password: document.getElementById('regPass').value,
        security_question: document.getElementById('regQuestion').value,
        security_answer: document.getElementById('regAnswer').value.trim()
      };

      const emailOk = registerValidationState.email.ok && registerValidationState.email.value === payload.email;
      const mobileOk = registerValidationState.mobile.ok && registerValidationState.mobile.value === payload.mobile;
      const usernameOk = registerValidationState.username.ok && registerValidationState.username.value === payload.username;

      if (!emailOk || !mobileOk || !usernameOk) {
        throw new Error('Please validate email, mobile number, and username before creating your account.');
      }

      const data = await api('/api/register/otp/start', {
        method: 'POST',
        body: JSON.stringify(payload)
      });

      document.getElementById('otpInfo').textContent = `An email OTP was sent to ${data.email_mask}. Enter it to complete your account creation.`;
      setMsg('An OTP has been sent to your email. Please check your inbox.', true);
      setTimeout(() => showAuthForm('otp'), 1000);
    } catch (err) {
      setMsg(err.message || 'Request failed');
    }
  };

  otpVerifyForm.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/register/otp/verify', { method: 'POST', body: JSON.stringify({
        email: registerPendingEmail,
        email_otp: document.getElementById('emailOtp').value.trim()
      })});
      location.href = '/dashboard.html';
    } catch (err) {
      setMsg(err.message);
    }
  };

}

async function setupCoursesPage() {
  await renderProducts('course', 'coursesGrid');
  await renderToolsFallback();
  if (typeof renderBundlesSection === 'function') await renderBundlesSection();
}

async function setupCheckout() {
  const card = document.getElementById('checkoutWrap');
  if (!card) return;
  const user = await loadSession();
  if (!user) {
    card.innerHTML = `<div class="panel"><h2>Login Required</h2><p class="small">Please login first.</p><div class="mt"><a class="btn" href="/login.html">Go to Login</a></div></div>`;
    return;
  }
  const id = localStorage.getItem('selectedProductId');
  if (!id) {
    card.innerHTML = `<div class="panel"><h2>No Product Selected</h2><p class="small">Please select a course or bundle from the courses page.</p><div class="mt"><a class="btn" href="/courses.html">Browse</a></div></div>`;
    return;
  }
  const item = await api(`/api/products/${id}`);
  const settings = await loadSettings();
  const amount = Number(item.price || 0).toFixed(2);
  const upiId = settings.upi || settings.payment_upi || '';
  const payeeName = settings.brand || 'Itstime4Tech';
  const note = item.title || 'Itstime4Tech Purchase';
  const upiUrl = `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(payeeName)}&am=${encodeURIComponent(amount)}&cu=INR&tn=${encodeURIComponent(note)}`;
  const qrUrl = `https://quickchart.io/qr?size=320&text=${encodeURIComponent(upiUrl)}`;

  card.innerHTML = `
    <div class="panel">
      <h2>Order Summary</h2>
      <div class="info-list">
        <div class="info-item"><span>Product</span><strong>${escapeHtml(item.title)}</strong></div>
        <div class="info-item"><span>Type</span><strong>${escapeHtml((() => { const t = String(item.type || '').trim().toLowerCase(); return t === 'course' ? 'course' : (t === 'bundle' ? 'bundle' : 'tools'); })())}</strong></div>
        <div class="info-item"><span>Locked Amount</span><strong>₹${amount}</strong></div>
        <div class="info-item"><span>User</span><strong>${escapeHtml(user.name)} (${escapeHtml(user.username)})</strong></div>
      </div>
      <div class="notice mt success-notice">The payable amount is locked to this product price. Users cannot edit it.</div>
    </div>
    <div class="panel">
      <h2>Scan & Pay</h2>
      <div class="center mb">
        <img id="dynamicQrImage" src="${qrUrl}" alt="Dynamic payment QR" style="max-width:320px;border-radius:16px;background:#fff;padding:10px;margin:0 auto 12px">
        <div class="small">UPI ID: <span>${escapeHtml(upiId)}</span></div>
        <div class="small">Amount: <strong>₹${amount}</strong></div>
      </div>
      <div class="row mt" style="justify-content:center">
        <a class="btn" href="${upiUrl}">Pay via UPI App</a>
      </div>
      <form id="paymentForm" class="mt">
        <label>Amount</label>
        <input id="lockedAmount" value="₹${amount}" readonly disabled>
        <label>UTR / Transaction Number</label>
        <input id="utr" placeholder="Enter UTR number" required>
        <label>Payer Name</label>
        <input id="payer" placeholder="Enter payer name" value="${escapeHtml(user.name)}" required>
        <div class="mt"><button class="btn" type="submit">Submit Payment</button></div>
      </form>
      <div class="notice" id="payMsg">Scan the QR code or tap the UPI button. The amount is already filled and locked.</div>
    </div>`;
  document.getElementById('paymentForm').onsubmit = async (e) => {
    e.preventDefault();
    const msg = document.getElementById('payMsg');
    try {
      await api('/api/payments', { method: 'POST', body: JSON.stringify({ product_id: id, utr: document.getElementById('utr').value.trim(), payer_name: document.getElementById('payer').value.trim() }) });
      msg.textContent = 'Payment submitted successfully.';
      msg.classList.add('success-notice');
    } catch (err) {
      msg.textContent = err.message;
      msg.classList.remove('success-notice');
    }
  };
}


async function setupDashboard() {
  const wrap = document.getElementById('dashboardWrap');
  if (!wrap) return;
  try {
    const data = await api('/api/my-dashboard');
    wrap.innerHTML = `
      <div class="panel">
        <h2>Profile</h2>
        <div class="info-list">
          <div class="info-item"><span>Name</span><strong>${escapeHtml(data.user.name)}</strong></div>
          <div class="info-item"><span>Username</span><strong>${escapeHtml(data.user.username)}</strong></div>
          <div class="info-item"><span>Email</span><strong>${escapeHtml(data.user.email)}</strong></div>
          <div class="info-item"><span>Mobile</span><strong>${escapeHtml(data.user.mobile || '-')}</strong></div>
        </div>
      </div>
      <div class="panel">
        <h2>Approved Access</h2>
        ${data.owned.length ? data.owned.map(p => `<div class="info-item"><span>${escapeHtml(p.product.type === 'bundle' ? 'tools' : p.product.type)}</span><strong>${escapeHtml(p.product.title)}</strong><div class="row mt">${p.product.content_link && p.product.content_link !== '#' ? `<a class="btn" href="/course-view.html?id=${p.product.id}">Open Content</a>` : `<button class="btn-ghost" type="button">Content link not added yet</button>`}</div></div>`).join('') : '<div class="empty">No approved products are available yet.</div>'}
      </div>
      <div class="table-card" style="grid-column:1/-1">
        <h2>My Payment History</h2>
        ${data.payments.length ? `<table class="table"><thead><tr><th>Product</th><th>UTR</th><th>Amount</th><th>Status</th><th>Date</th></tr></thead><tbody>${data.payments.map(p => `<tr><td>${p.product ? escapeHtml(p.product.title) : '-'}</td><td>${escapeHtml(p.utr)}</td><td>₹${p.amount}</td><td><span class="status ${p.status}">${p.status}</span></td><td>${new Date(p.submitted_at).toLocaleString()}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No payments submitted yet.</div>'}
      </div>`;

    const serialWrap = document.getElementById('serialStatusWrap');
    if (serialWrap) {
      const reqs = data.serial_requests || [];
      serialWrap.innerHTML = reqs.length
        ? `<h2>Serial Register Status</h2><table class="table"><thead><tr><th>Serial Number</th><th>Status</th><th>Amount</th><th>Payment</th><th>Software</th><th>Date</th></tr></thead><tbody>${reqs.map(r => `<tr><td>${escapeHtml(r.serial_number)}</td><td><span class="status Submitted">${escapeHtml(r.status || 'Submitted')}</span></td><td>₹${Number(r.price || 0)}</td><td>${Number(r.price || 0) > 0 ? (r.payment_status === 'Submitted' ? 'Submitted' : `<a class="btn-ghost" href="/serial-payment.html?id=${r.id}">Pay Now</a>`) : '-'}</td><td>${r.support_file_link ? `<a class="btn-ghost" href="${r.support_file_link}" target="_blank" rel="noopener noreferrer">${escapeHtml(r.support_file_title || 'Download')}</a>` : '-'}</td><td>${new Date(r.created_at).toLocaleString()}</td></tr>`).join('')}</tbody></table>`
        : '<h2>Serial Register Status</h2><div class="empty">No serial register requests yet.</div>';
    }
  } catch (_err) {
    wrap.innerHTML = `<div class="panel"><h2>Login Required</h2><p class="small">Please login first.</p><div class="mt"><a class="btn" href="/login.html">Go to Login</a></div></div>`;
  }
}

async function setupAdmin() {
  const loginBox = document.getElementById('adminLoginBox');
  const dash = document.getElementById('adminDash');
  async function tryLoad() {
    try {
      await loadSession();
      if (!state.admin) throw new Error('No admin');
      loginBox.classList.add('hidden');
      dash.classList.remove('hidden');
      await renderAdmin();
    } catch {
      loginBox.classList.remove('hidden');
      dash.classList.add('hidden');
    }
  }
  document.getElementById('adminLoginForm').onsubmit = async (e) => {
    e.preventDefault();
    const msg = document.getElementById('adminMsg');
    try {
      await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ username: document.getElementById('adminUser').value.trim(), password: document.getElementById('adminPass').value }) });
      msg.textContent = 'Login successful';
      msg.classList.add('success-notice');
      await tryLoad();
    } catch (err) {
      msg.textContent = err.message;
      msg.classList.remove('success-notice');
    }
  };
  const productForm = document.getElementById('productForm');
  if (productForm) {
    const productIdField = document.getElementById('productId');
    const productSubmitBtn = document.getElementById('productSubmitBtn');
    const productCancelBtn = document.getElementById('productCancelBtn');
    const productImagePreview = document.getElementById('productImagePreview');
    const imageUrlInput = productForm.querySelector('[name="image_url"]');
    const imageFileInput = productForm.querySelector('[name="image"]');

    const resetProductForm = () => {
      productForm.reset();
      if (productIdField) productIdField.value = '';
      if (productSubmitBtn) productSubmitBtn.textContent = 'Add Item';
      if (productCancelBtn) productCancelBtn.classList.add('hidden');
      if (productImagePreview) productImagePreview.innerHTML = '<div class="preview-placeholder">Thumbnail preview will appear here</div>';
    };
    window.resetProductEditor = resetProductForm;

    const updatePreview = (src) => {
      if (!productImagePreview) return;
      const safeSrc = String(src || '').trim();
      productImagePreview.innerHTML = safeSrc ? `<img src="${safeSrc}" alt="Preview">` : '<div class="preview-placeholder">Thumbnail preview will appear here</div>';
    };

    imageUrlInput?.addEventListener('input', () => {
      if (imageUrlInput.value.trim()) updatePreview(imageUrlInput.value.trim());
    });
    imageFileInput?.addEventListener('change', () => {
      const file = imageFileInput.files && imageFileInput.files[0];
      if (!file) return;
      updatePreview(URL.createObjectURL(file));
    });
    productCancelBtn?.addEventListener('click', resetProductForm);

    productForm.onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(productForm);
      const msg = document.getElementById('productMsg');
      const editingId = productIdField?.value;
      try {
        if (editingId) {
          await api(`/api/admin/products/${editingId}`, { method: 'PUT', body: fd, headers: {} });
          msg.textContent = 'Item updated successfully';
        } else {
          await api('/api/admin/products', { method: 'POST', body: fd, headers: {} });
          msg.textContent = 'Item added successfully';
        }
        msg.classList.add('success-notice');
        resetProductForm();
        await renderAdmin();
      } catch (err) {
        msg.textContent = err.message;
        msg.classList.remove('success-notice');
      }
    };
  }
  document.getElementById('userSearch')?.addEventListener('input', renderAdminUsersOnly);
  document.getElementById('paymentFilter')?.addEventListener('change', renderAdminPaymentsOnly);
  bindSerialRegisterAdminForm();
  await tryLoad();
}

function renderAdminUsersOnly() {
  if (!state.adminData) return;
  const q = (document.getElementById('userSearch')?.value || '').trim().toLowerCase();
  const users = state.adminData.users.filter(user => !q || [user.name, user.username, user.email, user.mobile].join(' ').toLowerCase().includes(q));
  const productOptions = state.adminData.products.map(item => `<option value="${item.id}">${escapeHtml(item.title)} (${escapeHtml((() => { const t = String(item.type || '').trim().toLowerCase(); return t === 'course' ? 'course' : (t === 'bundle' ? 'bundle' : 'tools'); })())})</option>`).join('');
  const html = users.length ? users.map(user => `
    <div class="user-card">
      <div class="user-card-top">
        <div>
          <h3>${escapeHtml(user.name || user.username)}</h3>
          <p>@${escapeHtml(user.username)} · ${escapeHtml(user.email || '-')}</p>
        </div>
        <span class="status ${user.is_blocked ? 'Rejected' : 'Approved'}">${user.is_blocked ? 'Blocked' : 'Active'}</span>
      </div>
      <div class="mini-grid">
        <div class="mini-box"><span>Mobile</span><strong>${escapeHtml(user.mobile || '-')}</strong></div>
        <div class="mini-box"><span>Joined</span><strong>${user.created_at ? new Date(user.created_at).toLocaleDateString() : '-'}</strong></div>
        <div class="mini-box"><span>Approved Access</span><strong>${user.approved_products.length}</strong></div>
        <div class="mini-box"><span>Recovery Setup</span><strong>${user.has_security_question ? 'Enabled' : 'Missing'}</strong></div>
      </div>
      <div class="token-list">${user.approved_products.length ? user.approved_products.map(product => `<span class="token">${escapeHtml(product.title)} <button type="button" class="token-remove" onclick="removeAccess(${user.id},${product.id})">×</button></span>`).join('') : '<span class="small">No approved products yet.</span>'}</div>
      <div class="row mt">
        <select id="assignProduct-${user.id}"><option value="">Select product to assign</option>${productOptions}</select>
        <button class="btn" type="button" onclick="assignAccess(${user.id})">Assign Product</button>
        <button class="btn-ghost" type="button" onclick='openUserEditor(${JSON.stringify(user).replace(/'/g, '&#39;')})'>Edit User</button>
        <button class="btn-ghost" type="button" onclick="toggleBlock(${user.id}, ${user.is_blocked ? 'false' : 'true'})">${user.is_blocked ? 'Unblock' : 'Block'}</button>
        <button class="btn-danger" type="button" onclick="deleteUser(${user.id})">Delete</button>
      </div>
      <div class="table-wrap mt">${user.payments.length ? `<table class="table compact-table"><thead><tr><th>Product</th><th>UTR</th><th>Status</th></tr></thead><tbody>${user.payments.slice(0, 5).map(payment => `<tr><td>${payment.product ? escapeHtml(payment.product.title) : '-'}</td><td>${escapeHtml(payment.utr)}</td><td><span class="status ${payment.status}">${payment.status}</span></td></tr>`).join('')}</tbody></table>` : '<div class="empty">No payment history.</div>'}</div>
    </div>`).join('') : '<div class="empty">No users found.</div>';
  document.getElementById('usersGrid').innerHTML = html;
}

function renderAdminPaymentsOnly() {
  if (!state.adminData) return;
  const filter = document.getElementById('paymentFilter')?.value || 'all';
  const payments = state.adminData.payments.filter(item => filter === 'all' ? true : item.status === filter);
  document.getElementById('paymentsTable').innerHTML = payments.length ? `<table class="table"><thead><tr><th>User</th><th>Product</th><th>UTR</th><th>Amount</th><th>Status</th><th>Action</th></tr></thead><tbody>${payments.map(p => `<tr><td>${p.user ? escapeHtml(p.user.username) : '-'}</td><td>${p.product ? escapeHtml(p.product.title) : '-'}</td><td>${escapeHtml(p.utr)}</td><td>₹${p.amount}</td><td><span class="status ${p.status}">${p.status}</span></td><td><div class="row"><button class="btn" onclick="setPaymentStatus(${p.id},'Approved')">Approve</button><button class="btn-ghost" onclick="setPaymentStatus(${p.id},'Rejected')">Reject</button><button class="btn-danger" onclick="deletePayment(${p.id})">Delete</button></div></td></tr>`).join('')}</tbody></table>` : '<div class="empty">No payment records available yet.</div>';
}

async function renderAdmin() {
  state.adminData = await api('/api/admin/overview');
  const data = state.adminData;
  document.getElementById('adminStats').innerHTML = `
    <div class="stat"><h3>${data.stats.users}</h3><p>Total Users</p></div>
    <div class="stat"><h3>${data.stats.products}</h3><p>Products</p></div>
    <div class="stat"><h3>${data.stats.submitted}</h3><p>Pending Payments</p></div>
    <div class="stat"><h3>${data.stats.blockedUsers}</h3><p>Blocked Users</p></div>
    <div class="stat"><h3>${data.stats.approved}</h3><p>Approved Payments</p></div>
    <div class="stat"><h3>₹${data.stats.revenue}</h3><p>Total Revenue</p></div>`;
  document.getElementById('productsTable').innerHTML = data.products.length ? `<table class="table"><thead><tr><th>Title</th><th>Type</th><th>Price</th><th>Status</th><th>Link</th><th>Action</th></tr></thead><tbody>${data.products.map(item => `<tr><td><div class="product-admin-cell"><img src="${item.image || '/assets/bg.jpg'}" alt="${escapeHtml(item.title)}"><div><strong>${escapeHtml(item.title)}</strong><div class="small">${escapeHtml(item.description || 'No description').slice(0, 68)}</div></div></div></td><td>${escapeHtml((() => { const t = String(item.type || '').trim().toLowerCase(); return t === 'course' ? 'course' : (t === 'bundle' ? 'bundle' : 'tools'); })())}</td><td>₹${item.price}</td><td>${escapeHtml(item.status)}</td><td>${item.content_link && item.content_link !== '#' ? `<a href="${item.content_link}" target="_blank" rel="noopener noreferrer">Open</a>` : '-'}</td><td><div class="row"><button class="btn-ghost" type="button" onclick='openProductEditor(${JSON.stringify({"id":"${item.id}","type":"${item.type}","title":"${item.title}","description":"${item.description || ''}","price":"${item.price}","image":"${item.image || ''}","content_link":"${item.content_link || ''}","status":"${item.status || 'active'}"}).replace(/'/g,"&#39;")})'>Edit</button><button class="btn-danger" type="button" onclick="deleteProduct(${item.id})">Delete</button></div></td></tr>`).join('')}</tbody></table>` : '<div class="empty">No products yet.</div>';
  renderAdminUsersOnly();
  renderAdminPaymentsOnly();

  const reqEl = document.getElementById('serialRequestsTable');
  if (reqEl) {
    const reqs = data.serial_requests || [];
    reqEl.innerHTML = reqs.length ? `<table class="table"><thead><tr><th>User</th><th>Serial Number</th><th>Note</th><th>Status</th><th>Amount</th><th>Payment</th><th>Software</th><th>Date</th><th>Action</th></tr></thead><tbody>${reqs.map(r => `<tr><td>${r.user ? escapeHtml(r.user.username) : '-'}</td><td>${escapeHtml(r.serial_number)}</td><td>${escapeHtml(r.note || '-')}</td><td><span class="status Submitted">${escapeHtml(r.status || 'Submitted')}</span></td><td>₹${Number(r.price || 0)}</td><td>${r.payment_status ? escapeHtml(r.payment_status) : '-'}</td><td>${r.support_file_link ? `<a href="${r.support_file_link}" target="_blank" rel="noopener noreferrer">${escapeHtml(r.support_file_title || 'Open File')}</a>` : '-'}</td><td>${new Date(r.created_at).toLocaleString()}</td><td><button class="btn-ghost" type="button" onclick="openSerialRegisterEditor(${r.id})">Edit</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">No serial register requests yet.</div>';
  }
}

window.setPaymentStatus = async function(id, status) {
  await api(`/api/admin/payments/${id}/status`, { method: 'PUT', body: JSON.stringify({ status }) });
  await renderAdmin();
};
window.deletePayment = async function(id) {
  await api(`/api/admin/payments/${id}`, { method: 'DELETE' });
  await renderAdmin();
};
window.deleteProduct = async function(id) {
  if (!confirm('Delete this product and its related payments?')) return;
  await api(`/api/admin/products/${id}`, { method: 'DELETE' });
  await renderAdmin();
};
window.openProductEditor = function(product) {
  const form = document.getElementById('productForm');
  if (!form) return;
  document.getElementById('productId').value = product.id;
  form.querySelector('[name="type"]').value = product.type || 'course';
  form.querySelector('[name="title"]').value = product.title || '';
  form.querySelector('[name="description"]').value = product.description || '';
  form.querySelector('[name="price"]').value = product.price ?? '';
  form.querySelector('[name="image_url"]').value = product.image && !String(product.image).startsWith('/uploads/') ? product.image : '';
  form.querySelector('[name="content_link"]').value = product.content_link && product.content_link !== '#' ? product.content_link : '';
  const preview = document.getElementById('productImagePreview');
  if (preview) preview.innerHTML = `<img src="${product.image || '/assets/bg.jpg'}" alt="Preview">`;
  const submitBtn = document.getElementById('productSubmitBtn');
  const cancelBtn = document.getElementById('productCancelBtn');
  if (submitBtn) submitBtn.textContent = 'Update Item';
  if (cancelBtn) cancelBtn.classList.remove('hidden');
  document.getElementById('productMsg').textContent = `Editing ${product.title}`;
  form.scrollIntoView({ behavior: 'smooth', block: 'start' });
};
window.toggleProductStatus = async function(id, status) {
  await api(`/api/admin/products/${id}`, { method: 'PUT', body: JSON.stringify({ status }) });
  await renderAdmin();
};
window.assignAccess = async function(userId) {
  const select = document.getElementById(`assignProduct-${userId}`);
  if (!select?.value) return alert('Select a product first.');
  await api(`/api/admin/users/${userId}/access`, { method: 'POST', body: JSON.stringify({ product_id: select.value }) });
  await renderAdmin();
};
window.removeAccess = async function(userId, productId) {
  await api(`/api/admin/users/${userId}/access/${productId}`, { method: 'DELETE' });
  await renderAdmin();
};
window.toggleBlock = async function(userId, blockState) {
  await api(`/api/admin/users/${userId}`, { method: 'PUT', body: JSON.stringify({ is_blocked: blockState === 'true' }) });
  await renderAdmin();
};
window.deleteUser = async function(userId) {
  if (!confirm('Delete this user and all related payments?')) return;
  await api(`/api/admin/users/${userId}`, { method: 'DELETE' });
  await renderAdmin();
};
window.openUserEditor = function(user) {
  const name = prompt('Update name', user.name || '');
  if (name === null) return;
  const email = prompt('Update email', user.email || '');
  if (email === null) return;
  const mobile = prompt('Update mobile', user.mobile || '');
  if (mobile === null) return;
  const password = prompt('Enter a new password or leave blank to keep the current one', '');
  const security_question = prompt('Update security question or leave blank to keep the current one', '');
  const security_answer = security_question ? prompt('Enter the new security answer', '') : '';
  api(`/api/admin/users/${user.id}`, { method: 'PUT', body: JSON.stringify({ name, email, mobile, password, security_question, security_answer }) }).then(renderAdmin).catch(err => alert(err.message));
};


async function setupLoginOtpPage() {
  const form = document.getElementById('loginOtpPageForm');
  if (!form) return;
  const pendingLoginUsername = sessionStorage.getItem('pendingLoginUsername') || '';
  const emailMask = sessionStorage.getItem('pendingLoginEmailMask') || '';
  const info = document.getElementById('loginOtpPageInfo');
  const msg = document.getElementById('loginOtpPageMsg');

  if (!pendingLoginUsername) {
    msg.textContent = 'Login session expired. Please login again.';
    form.classList.add('hidden');
    return;
  }

  if (emailMask) {
    info.textContent = `Enter the OTP sent to ${emailMask}.`;
  }

  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/login/verify', { method: 'POST', body: JSON.stringify({
        username: pendingLoginUsername,
        otp: document.getElementById('loginOtpPageInput').value.trim()
      })});
      sessionStorage.removeItem('pendingLoginUsername');
      sessionStorage.removeItem('pendingLoginEmailMask');
      await loadSession();
      location.href = '/dashboard.html';
    } catch (err) {
      msg.textContent = err.message;
    }
  };

  document.getElementById('resendLoginOtpPage')?.addEventListener('click', async () => {
    try {
      const data = await api('/api/login/resend-otp', { method: 'POST', body: JSON.stringify({ username: pendingLoginUsername }) });
      sessionStorage.setItem('pendingLoginEmailMask', data.email_mask || '');
      if (data.email_mask) info.textContent = `Enter the OTP sent to ${data.email_mask}.`;
      msg.textContent = 'A fresh login OTP was sent to your email.';
    } catch (err) {
      msg.textContent = err.message;
    }
  });
}

function setupCursor() {
  if (window.matchMedia('(pointer: coarse)').matches) return;
  document.body.classList.add('cursor-active');
  const ring = document.createElement('div');
  const dot = document.createElement('div');
  const trail = document.createElement('div');
  ring.className = 'cursor-ring';
  dot.className = 'cursor-dot';
  trail.className = 'cursor-trail';
  document.body.append(ring, trail, dot);

  let mx = window.innerWidth / 2;
  let my = window.innerHeight / 2;
  let tx = mx;
  let ty = my;

  window.addEventListener('mousemove', (e) => {
    mx = e.clientX;
    my = e.clientY;
    dot.style.transform = `translate(${mx}px, ${my}px)`;
  });

  document.addEventListener('mouseover', (e) => {
    const active = e.target.closest('a, button, input, select, textarea, .product-card, .user-card, .feature-card, .stat');
    document.body.classList.toggle('cursor-hovering', !!active);
  });

  function animate() {
    tx += (mx - tx) * 0.14;
    ty += (my - ty) * 0.14;
    ring.style.transform = `translate(${tx}px, ${ty}px)`;
    trail.style.transform = `translate(${(tx + mx) / 2}px, ${(ty + my) / 2}px)`;
    requestAnimationFrame(animate);
  }
  animate();
}

async function boot() {
  await loadSettings();
  await loadSession();
  bindLogout();
  setupCursor();
  const page = document.body.dataset.page;
  if (page === 'home') await setupHome();
  if (page === 'login') setupLogin();
  if (page === 'login-otp') setupLoginOtpPage();
  if (page === 'courses') await setupCoursesPage();
  if (page === 'serial-register') setupSerialRegisterForm();
  if (page === 'course-detail') setupCourseDetail();
  if (page === 'course-view') setupCourseView();
  if (page === 'checkout') setupCheckout();
  if (page === 'serial-payment') setupSerialPayment();
  if (page === 'dashboard') setupDashboard();
  if (page === 'admin') setupAdmin();
  if (page === 'forgot') setupForgotPassword();
}

document.addEventListener('DOMContentLoaded', boot);


async function setupCourseDetail() {
  const id = localStorage.getItem('selectedProductId');
  const wrap = document.getElementById('courseDetailWrap');
  if (!wrap || !id) return;
  const item = await api(`/api/products/${id}`);
  const typeLabel = (() => { const t = String(item.type || '').trim().toLowerCase(); return t === 'course' ? 'course' : (t === 'bundle' ? 'bundle' : 'tools'); })();

  let approvedOwned = false;
  let loggedUser = null;
  try {
    loggedUser = await loadSession();
    if (loggedUser) {
      const dashboard = await api('/api/my-dashboard');
      approvedOwned = (dashboard.owned || []).some(x => String(x.product?.id) === String(item.id));
    }
  } catch (_err) {}

  const actionHtml = approvedOwned
    ? `<a class="btn" href="/course-view.html?id=${item.id}">Open Content</a>`
    : `<button class="btn" onclick="goCheckout(${item.id})">Buy Now</button>`;

  const ownedNotice = approvedOwned
    ? `<div class="notice mt success-notice">This ${escapeHtml(typeLabel)} is already approved on your account. You can open it directly, so Buy Now is hidden to avoid confusion.</div>`
    : `<div class="notice mt">Direct content links stay hidden on the public page. After admin approval, the user can open the protected preview from the dashboard.</div>`;

  wrap.innerHTML = `
    <div class="two-col">
      <div class="panel">
        <img class="detail-image" src="${item.image || '/assets/bg.jpg'}" alt="${escapeHtml(item.title)}">
      </div>
      <div class="panel">
        <div class="badge">${escapeHtml(typeLabel)}</div>
        <h1 class="detail-title">${escapeHtml(item.title)}</h1>
        <p class="detail-desc">${escapeHtml(item.description || 'No description available yet.')}</p>
        <div class="price">₹${item.price}</div>
        ${ownedNotice}
        <div class="row mt">
          ${actionHtml}
          <a class="btn-ghost" href="/courses.html">Back</a>
        </div>
      </div>
    </div>`;
}

async function setupCourseView() {
  const wrap = document.getElementById('courseViewWrap');
  if (!wrap) return;
  const user = await loadSession();
  if (!user) {
    wrap.innerHTML = `<div class="panel"><h2>Login Required</h2><p class="small">Please login first.</p><div class="mt"><a class="btn" href="/login.html">Go to Login</a></div></div>`;
    return;
  }
  const params = new URLSearchParams(location.search);
  const id = params.get('id');
  if (!id) {
    wrap.innerHTML = `<div class="panel"><h2>Course not found</h2></div>`;
    return;
  }
  const data = await api('/api/my-dashboard');
  const owned = (data.owned || []).find(x => String(x.product?.id) === String(id));
  if (!owned || !owned.product) {
    wrap.innerHTML = `<div class="panel"><h2>Access Required</h2><p class="small">This product opens only after admin approval.</p><div class="mt"><a class="btn" href="/dashboard.html">Back to Dashboard</a></div></div>`;
    return;
  }
  const product = owned.product;
  wrap.innerHTML = `
    <div class="panel">
      <div class="badge">PROTECTED PREVIEW</div>
      <h2>${escapeHtml(product.title)}</h2>
      <p class="small">This page is available only after approval. The direct source link stays hidden from the public storefront.</p>
      ${product.content_link && product.content_link !== '#' ? `<div class="row mt"><a class="btn" href="${product.content_link}" target="_blank" rel="noopener noreferrer">Open Approved Content</a></div>` : `<div class="empty">Content link not added yet.</div>`}
    </div>`;
}


async function setupSerialRegisterForm() {
  const form = document.getElementById('serialRegisterForm');
  if (!form) return;
  const msg = document.getElementById('serialRegisterMsg');
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const user = state.session || await loadSession();
      if (!user) {
        location.href = '/login.html';
        return;
      }
      await api('/api/serial-check-requests', {
        method: 'POST',
        body: JSON.stringify({
          serial_number: document.getElementById('serialRegisterNumber').value.trim(),
          note: document.getElementById('serialRegisterNote').value.trim()
        })
      });
      form.reset();
      msg.textContent = 'Serial register request submitted successfully.';
      msg.classList.add('success-notice');
    } catch (err) {
      msg.textContent = err.message;
      msg.classList.remove('success-notice');
    }
  };
}


window.editSerialRequest = async function(id) {
  const req = (state.adminData?.serial_requests || []).find(x => String(x.id) === String(id));
  if (!req) return alert('Serial request not found');
  const status = prompt('Update status', req.status || 'Submitted');
  if (status === null) return;
  const support_file_title = prompt('Support file title (optional)', req.support_file_title || '');
  if (support_file_title === null) return;
  const support_file_link = prompt('Support file link (optional)', req.support_file_link || '');
  if (support_file_link === null) return;
  try {
    await api(`/api/admin/serial-requests/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ status, support_file_title, support_file_link })
    });
    await renderAdmin();
  } catch (err) {
    alert(err.message);
  }
};


async function renderToolsFallback() {
  const targets = [
    document.getElementById('toolsGrid'),
    document.getElementById('homeTools')
  ].filter(Boolean);
  if (!targets.length) return;
  try {
    const items = await api('/api/tools');
    const html = items && items.length
      ? items.map(item => productCard(item, 'Buy Now')).join('')
      : '<div class="empty">No tools are available at the moment.</div>';
    targets.forEach(el => { el.innerHTML = html; });
  } catch (err) {
    console.error('tools render error', err);
  }
}


window.openSerialRegisterEditor = function(id) {
  const item = (state.adminData?.serial_requests || []).find(x => String(x.id) === String(id));
  if (!item) return alert('Serial request not found');
  document.getElementById('serialRequestId').value = item.id;
  document.getElementById('serialAdminNumber').value = item.serial_number || '';
  document.getElementById('serialAdminStatus').value = item.status || 'Submitted';
  document.getElementById('serialAdminPrice').value = item.price || 0;
  document.getElementById('serialAdminFileTitle').value = item.support_file_title || '';
  document.getElementById('serialAdminFileLink').value = item.support_file_link || '';
  const msg = document.getElementById('serialAdminMsg');
  if (msg) msg.textContent = `Editing serial request for ${item.user ? item.user.username : 'user'}`;
  document.getElementById('serialAdminCancel')?.classList.remove('hidden');
};

function resetSerialRegisterEditor() {
  const form = document.getElementById('serialAdminForm');
  if (form) form.reset();
  document.getElementById('serialRequestId').value = '';
  const msg = document.getElementById('serialAdminMsg');
  if (msg) msg.textContent = 'Pick any serial request from the table below.';
  document.getElementById('serialAdminCancel')?.classList.add('hidden');
}

async function bindSerialRegisterAdminForm() {
  const form = document.getElementById('serialAdminForm');
  if (!form) return;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const id = document.getElementById('serialRequestId').value;
    if (!id) return alert('Select a serial request from the table first.');
    try {
      await api(`/api/admin/serial-requests/${id}`, {
        method: 'PUT',
        body: JSON.stringify({
          status: document.getElementById('serialAdminStatus').value,
          price: document.getElementById('serialAdminPrice').value,
          support_file_title: document.getElementById('serialAdminFileTitle').value.trim(),
          support_file_link: document.getElementById('serialAdminFileLink').value.trim()
        })
      });
      resetSerialRegisterEditor();
      await renderAdmin();
      const msg = document.getElementById('serialAdminMsg');
      if (msg) {
        msg.textContent = 'Serial register updated successfully';
        msg.classList.add('success-notice');
      }
    } catch (err) {
      const msg = document.getElementById('serialAdminMsg');
      if (msg) {
        msg.textContent = err.message;
        msg.classList.remove('success-notice');
      }
    }
  };
  document.getElementById('serialAdminCancel')?.addEventListener('click', resetSerialRegisterEditor);
}

async function setupSerialPayment() {
  const wrap = document.getElementById('serialPaymentWrap');
  if (!wrap) return;
  try {
    const user = state.session || await loadSession();
    if (!user) {
      location.href = '/login.html';
      return;
    }
    const params = new URLSearchParams(location.search);
    const id = params.get('id');
    if (!id) throw new Error('Serial request not found');
    const data = await api('/api/my-dashboard');
    const settings = await loadSettings();
    const req = (data.serial_requests || []).find(x => String(x.id) === String(id));
    if (!req) throw new Error('Serial request not found');
    if (req.status !== 'Approved') {
      wrap.innerHTML = `<div class="panel"><div class="badge">SERIAL PAYMENT</div><h2>Waiting for Admin Approval</h2><p class="small">Admin approval ke baad hi payment option aayega.</p><div class="notice mt">Current status: ${escapeHtml(req.status || 'Submitted')}</div></div>`;
      return;
    }

    const amount = Number(req.price || 0).toFixed(2);
    const upiId = settings.serial_payment_upi || settings.upi || settings.payment_upi || 'paytmqr5ikl08@ptys';
    const payeeName = settings.serial_payment_name || settings.brand || 'Itstime4Tech';
    const note = `Serial Register #${req.id}`;
    const upiLink = `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(payeeName)}&am=${encodeURIComponent(amount)}&cu=INR&tn=${encodeURIComponent(note)}`;
    const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodeURIComponent(upiLink)}`;

    wrap.innerHTML = `
      <div class="two-col">
        <div class="panel">
          <div class="badge">SERIAL PAYMENT</div>
          <h2>Complete Payment</h2>
          <div class="info-list">
            <div class="info-item"><span>Serial Number</span><strong>${escapeHtml(req.serial_number)}</strong></div>
            <div class="info-item"><span>Status</span><strong>${escapeHtml(req.status || 'Submitted')}</strong></div>
            <div class="info-item"><span>Locked Amount</span><strong>₹${amount}</strong></div>
            <div class="info-item"><span>UPI ID</span><strong>${escapeHtml(upiId)}</strong></div>
          </div>
          <div class="notice mt">QR me admin-set amount auto-filled hai. Payment app me same amount prefilled aayega.</div>
          <div class="center mt">
            <img id="serialDynamicQr" src="${qrUrl}" alt="Dynamic UPI QR" style="max-width:300px;border-radius:16px;background:#fff;padding:10px;margin:0 auto 12px">
          </div>
          <div class="row mt" style="justify-content:center">
            <a class="btn" href="${upiLink}">Pay via UPI App</a>
          </div>
        </div>
        <div class="panel">
          <h2>Submit UTR</h2>
          <form id="serialPaymentForm">
            <label>Amount</label>
            <input id="serialLockedAmount" value="₹${amount}" readonly disabled>
            <label>UTR / Transaction Number</label>
            <input id="serialPaymentUtr" placeholder="Enter UTR number" required>
            <div class="mt"><button class="btn" type="submit">Submit Payment</button></div>
          </form>
          <div class="notice" id="serialPaymentMsg">Payment submit karne ke baad admin verify karega aur software link dega.</div>
        </div>
      </div>`;

    document.getElementById('serialPaymentForm').onsubmit = async (e) => {
      e.preventDefault();
      const msg = document.getElementById('serialPaymentMsg');
      try {
        await api(`/api/serial-requests/${id}/payment`, {
          method: 'POST',
          body: JSON.stringify({ utr: document.getElementById('serialPaymentUtr').value.trim() })
        });
        msg.textContent = 'Serial payment submitted successfully.';
        msg.classList.add('success-notice');
      } catch (err) {
        msg.textContent = err.message;
        msg.classList.remove('success-notice');
      }
    };
  } catch (err) {
    wrap.innerHTML = `<div class="panel"><h2>${escapeHtml(err.message || 'Error')}</h2></div>`;
  }
}

async function setupForgotPassword() {
  const forgotForm = document.getElementById('forgotPasswordForm');
  const resetForm = document.getElementById('resetPasswordForm');
  const msg = document.getElementById('forgotMsg');
  if (!forgotForm || !resetForm || !msg) return;

  const showReset = () => {
    forgotForm.classList.add('hidden');
    resetForm.classList.remove('hidden');
  };

  forgotForm.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const data = await api('/api/forgot-password', {
        method: 'POST',
        body: JSON.stringify({
          identifier: document.getElementById('fpIdentifier').value.trim()
        })
      });
      msg.textContent = data.message || 'OTP sent to your email';
      msg.classList.add('success-notice');
      showReset();
    } catch (err) {
      msg.textContent = err.message || 'Request failed';
      msg.classList.remove('success-notice');
    }
  };

  resetForm.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const newPasswordValue = document.getElementById('fpNewPassword').value;
      if (!validateStrongPasswordClient(newPasswordValue)) throw new Error('Password must include letters, numbers, and @ or # or $');
      const data = await api('/api/reset-password', {
        method: 'POST',
        body: JSON.stringify({
          otp: document.getElementById('fpOtp').value.trim(),
          new_password: document.getElementById('fpNewPassword').value
        })
      });
      msg.textContent = data.message || 'Password reset successful';
      msg.classList.add('success-notice');
      resetForm.reset();
      setTimeout(() => { location.href = '/login.html'; }, 1200);
    } catch (err) {
      msg.textContent = err.message || 'Request failed';
      msg.classList.remove('success-notice');
    }
  };

  document.getElementById('fpResendOtp').onclick = async () => {
    try {
      const data = await api('/api/forgot-password/resend', { method: 'POST' });
      msg.textContent = data.message || 'OTP resent';
      msg.classList.add('success-notice');
    } catch (err) {
      msg.textContent = err.message || 'Request failed';
      msg.classList.remove('success-notice');
    }
  };
}

function validateStrongPasswordClient(password) {
  const value = String(password || '');
  return /^(?=.*[A-Za-z])(?=.*\d)(?=.*[@#$])[A-Za-z\d@#$]{6,}$/.test(value);
}

function getRegisterValidateCheckbox() {
  return document.getElementById('validateCheckbox') ||
         document.getElementById('termsCheck') ||
         document.querySelector('#registerForm input[type="checkbox"]');
}


function getCreateAccountValidateCheckbox() {
  return (
    document.getElementById('validateCheckbox') ||
    document.getElementById('registerValidate') ||
    document.querySelector('#registerForm input[type="checkbox"]')
  );
}

function showOtpStepSoon() {
  setTimeout(() => {
    if (typeof showAuthForm === 'function') {
      showAuthForm('otp');
    } else {
      document.getElementById('registerForm')?.classList.add('hidden');
      document.getElementById('otpVerifyForm')?.classList.remove('hidden');
    }
  }, 1000);
}


document.addEventListener('DOMContentLoaded', () => {
  const registerForm = document.getElementById('registerForm');
  if (!registerForm) return;
  registerForm.addEventListener('submit', (e) => {
    const validateBox = getCreateAccountValidateCheckbox();
    if (validateBox && !validateBox.checked) {
      e.preventDefault();
      e.stopPropagation();
      const msg = document.getElementById('registerMsg') || document.getElementById('authMsg');
      if (msg) {
        msg.textContent = 'Please click validate before creating account';
        msg.classList.remove('success-notice');
      } else {
        alert('Please click validate before creating account');
      }
    }
  }, true);
});


async function renderBundlesSection() {
  const targets = [
    document.getElementById('bundlesGrid'),
    document.getElementById('homeBundles')
  ].filter(Boolean);
  if (!targets.length) return;
  try {
    const items = await api('/api/bundles');
    const html = items && items.length
      ? items.map(item => productCard(item, 'Buy Now')).join('')
      : '<div class="empty">No bundles are available at the moment.</div>';
    targets.forEach(el => { el.innerHTML = html; });
  } catch (err) {
    console.error('bundles render error', err);
  }
}


document.addEventListener('DOMContentLoaded', () => {
  const registerForm = document.getElementById('registerForm');
  if (!registerForm) return;
  registerForm.addEventListener('submit', (e) => {
    const emailStatus = document.getElementById('emailStatus');
    const mobileStatus = document.getElementById('mobileStatus');
    const usernameStatus = document.getElementById('usernameStatus');
    const ok = (el) => !!el && el.classList.contains('ok');
    if (!(ok(emailStatus) && ok(mobileStatus) && ok(usernameStatus))) {
      e.preventDefault();
      e.stopPropagation();
      const msg = document.getElementById('authMessage') || document.getElementById('registerMsg');
      if (msg) {
        msg.textContent = 'Please validate email, mobile number, and username before creating your account.';
        msg.classList.remove('success-notice');
      }
    }
  }, true);
});


function initAdminSideNav() {
  const links = document.querySelectorAll('.admin-side-link');
  if (!links.length) return;
  links.forEach(link => {
    link.addEventListener('click', () => {
      links.forEach(x => x.classList.remove('active'));
      link.classList.add('active');
    });
  });
}

document.addEventListener('DOMContentLoaded', () => {
  if (document.body.dataset.page === 'admin') {
    initAdminSideNav();
  }
});

// ===== GOD LEVEL FEATURES =====

// animated counters
function animateCounters(){
  document.querySelectorAll('.counter').forEach(el=>{
    let target = Number(el.innerText) || 0;
    let count = 0;
    let step = Math.ceil(target/50);
    let interval = setInterval(()=>{
      count += step;
      if(count>=target){
        el.innerText = target;
        clearInterval(interval);
      }else{
        el.innerText = count;
      }
    },20);
  });
}

// modal
function showModal(msg){
  let modal = document.getElementById('globalModal');
  if(!modal){
    modal = document.createElement('div');
    modal.id = 'globalModal';
    modal.className = 'modal';
    modal.innerHTML = `<div class="modal-box"><p id="modalText"></p><br><button onclick="closeModal()">OK</button></div>`;
    document.body.appendChild(modal);
  }
  document.getElementById('modalText').innerText = msg;
  modal.classList.add('active');
}
function closeModal(){
  document.getElementById('globalModal').classList.remove('active');
}

// fake chart render
function renderCharts(){
  const charts = document.querySelectorAll('.chart-box');
  charts.forEach(c=>{
    c.innerText = "Chart Visualization (Premium Feature)";
  });
}

document.addEventListener('DOMContentLoaded', ()=>{
  if(document.body.dataset.page === 'admin'){
    animateCounters();
    renderCharts();
  }
});


function renderAdminCharts() {
  if (!window.Chart || !state.adminData) return;

  const products = state.adminData.products || [];
  const payments = state.adminData.payments || [];
  const serials = state.adminData.serial_requests || [];

  const typeCounts = { course: 0, tools: 0, bundle: 0 };
  products.forEach(item => {
    const t = String(item.type || '').trim().toLowerCase();
    if (t === 'course') typeCounts.course += 1;
    else if (t === 'bundle') typeCounts.bundle += 1;
    else typeCounts.tools += 1;
  });

  const paymentSubmitted = payments.length;
  const serialPending = serials.filter(x => String(x.payment_status || '').toLowerCase() !== 'verified').length;
  const serialVerified = serials.filter(x => String(x.payment_status || '').toLowerCase() === 'verified').length;

  const typeEl = document.getElementById('adminTypeChart');
  const opsEl = document.getElementById('adminOpsChart');

  if (typeEl) {
    const old = Chart.getChart(typeEl);
    if (old) old.destroy();
    new Chart(typeEl, {
      type: 'doughnut',
      data: {
        labels: ['Courses', 'Tools', 'Bundles'],
        datasets: [{
          data: [typeCounts.course, typeCounts.tools, typeCounts.bundle],
          borderWidth: 0
        }]
      },
      options: {
        responsive: true,
        plugins: {
          legend: { labels: { color: '#ffffff' } }
        }
      }
    });
  }

  if (opsEl) {
    const old = Chart.getChart(opsEl);
    if (old) old.destroy();
    new Chart(opsEl, {
      type: 'bar',
      data: {
        labels: ['Payments', 'Serial Pending', 'Serial Verified'],
        datasets: [{
          data: [paymentSubmitted, serialPending, serialVerified],
          borderWidth: 0
        }]
      },
      options: {
        responsive: true,
        plugins: {
          legend: { display: false }
        },
        scales: {
          x: { ticks: { color: '#ffffff' }, grid: { color: 'rgba(255,255,255,.08)' } },
          y: { ticks: { color: '#ffffff' }, grid: { color: 'rgba(255,255,255,.08)' } }
        }
      }
    });
  }
}

const __oldRenderAdmin = typeof renderAdmin === 'function' ? renderAdmin : null;
if (__oldRenderAdmin) {
  renderAdmin = async function(...args) {
    const result = await __oldRenderAdmin.apply(this, args);
    setTimeout(() => {
      try { renderAdminCharts(); } catch (_err) {}
    }, 50);
    return result;
  };
}
