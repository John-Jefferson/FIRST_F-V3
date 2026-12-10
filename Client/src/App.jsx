import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { supabase, supabaseConfigured } from './supabase.js';

function isPasswordRecoveryRedirect() {
  const hashParams = new URLSearchParams(window.location.hash.slice(1));
  const searchParams = new URLSearchParams(window.location.search);
  return hashParams.get('type') === 'recovery' || searchParams.get('type') === 'recovery';
}

const PERMISSIONS = [
  'customers.view', 'customers.add', 'customers.edit', 'customers.delete',
  'products.view', 'products.add', 'products.edit', 'products.delete',
  'products.priceAdd', 'products.priceEdit', 'products.priceDelete',
  'hr.view', 'hr.jobAdd', 'hr.jobEdit', 'hr.jobDelete', 'hr.deptAdd', 'hr.deptEdit',
  'hr.deptDelete', 'hr.empAdd', 'hr.empEdit', 'hr.empDelete', 'hr.jhView', 'hr.jhAdd',
  'hr.jhEdit', 'hr.jhDelete',
  'sales.view', 'sales.add', 'sales.edit', 'sales.delete',
  'sales.detailView', 'sales.detailAdd', 'sales.detailEdit', 'sales.detailDelete',
  'reports.view', 'reports.topCustomers', 'reports.productMaster', 'reports.topProducts',
  'reports.activeEmployees', 'reports.allEmployees', 'reports.empJobHistory', 'reports.topSales',
];
// A module action requires its matching view permission to be exposed in the UI.
const PERMISSION_GROUP_VIEWS = {
  customers: 'customers.view',
  products: 'products.view',
  hr: 'hr.view',
  sales: 'sales.view',
  reports: 'reports.view',
};
const EMPTY_DATA = {
  customers: [], products: [], prices: [], employees: [], jobs: [], departments: [],
  jobHistory: [], sales: [], saleDetails: [],
};
// ERP_TABLES is also the list of stable primary-keyed collections loaded into the workspace.
const ERP_TABLES = {
  customers: { name: 'customer', keys: ['custno'] },
  products: { name: 'product', keys: ['prodcode'] },
  prices: { name: 'pricehist', keys: ['effdate', 'prodcode'] },
  employees: { name: 'employee', keys: ['empno'] },
  jobs: { name: 'job', keys: ['jobcode'] },
  departments: { name: 'department', keys: ['deptcode'] },
  jobHistory: { name: 'jobhistory', keys: ['empno', 'jobcode', 'effdate'] },
  sales: { name: 'sales', keys: ['transno'] },
  saleDetails: { name: 'salesdetail', keys: ['transno', 'prodcode'] },
};
const WRITE_PERMISSIONS = {
  customers: { add: 'customers.add', edit: 'customers.edit', delete: 'customers.delete' },
  products: { add: 'products.add', edit: 'products.edit', delete: 'products.delete' },
  prices: { add: 'products.priceAdd', edit: 'products.priceEdit', delete: 'products.priceDelete' },
  employees: { add: 'hr.empAdd', edit: 'hr.empEdit', delete: 'hr.empDelete' },
  jobs: { add: 'hr.jobAdd', edit: 'hr.jobEdit', delete: 'hr.jobDelete' },
  departments: { add: 'hr.deptAdd', edit: 'hr.deptEdit', delete: 'hr.deptDelete' },
  jobHistory: { add: 'hr.jhAdd', edit: 'hr.jhEdit', delete: 'hr.jhDelete' },
  sales: { add: 'sales.add', edit: 'sales.edit', delete: 'sales.delete' },
  saleDetails: { add: 'sales.detailAdd', edit: 'sales.detailEdit', delete: 'sales.detailDelete' },
};
// Database columns use lowercase names; this map translates them to the app's camel-case names.
const DATABASE_FIELD_NAMES = {
  empno: 'empNo', lastname: 'lastName', firstname: 'firstName', birthdate: 'birthDate',
  hiredate: 'hireDate', sepdate: 'sepDate', deptcode: 'deptCode', deptname: 'deptName',
  jobcode: 'jobCode', jobdesc: 'jobDesc',
  effdate: 'effDate', custno: 'custNo', custname: 'custName', payterm: 'payterms',
  prodcode: 'prodCode', unitprice: 'unitPrice', transno: 'transNo', salesdate: 'salesDate',
  is_deleted: 'isDeleted',
};
function fromDatabaseRow(row) {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [DATABASE_FIELD_NAMES[key] || key, value]));
}

async function fetchAllRows(table) {
  const rows = [];
  const pageSize = 1000;
  // Supabase caps result sizes, so fetch every page in stable primary-key order.
  for (let offset = 0; ; offset += pageSize) {
    let query = supabase.from(table.name).select('*');
    for (const key of table.keys) query = query.order(key, { ascending: true });
    const { data, error } = await query.range(offset, offset + pageSize - 1);
    if (error) throw new Error(`Could not load ${table.name}: ${error.message}`);
    rows.push(...data.map(fromDatabaseRow));
    if (data.length < pageSize) return rows;
  }
}

async function fetchErpData() {
  if (!supabaseConfigured || !supabase) {
    throw new Error('ERP data connection is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in Client/.env.local, then restart Vite.');
  }
  const entries = await Promise.all(Object.entries(ERP_TABLES).map(async ([collection, table]) => [
    collection,
    await fetchAllRows(table),
  ]));
  return Object.fromEntries(entries);
}

function profileFromDatabase(row) {
  return {
    id: row.id,
    email: row.email,
    firstName: row.first_name,
    lastName: row.last_name,
    role: row.role,
    status: row.status,
    perms: Array.isArray(row.permissions) ? row.permissions : [],
  };
}

function toDatabaseRow(row, collection) {
  const overrides = collection === 'employees' ? { firstName: 'firstname', lastName: 'lastname' } : {};
  const databaseFields = Object.fromEntries(Object.entries(DATABASE_FIELD_NAMES).map(([column, field]) => [field, column]));
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [overrides[key] || databaseFields[key] || key, value]));
}

// Load the signed-in profile, account status, ERP rows, and managed users as one workspace snapshot.
async function loadWorkspace(userId) {
  const { data: profileRow, error: profileError } = await supabase
    .from('app_profiles').select('*').eq('id', userId).single();
  if (profileError) throw new Error(`Could not load your account profile: ${profileError.message}. Apply the Supabase security migration first.`);
  const user = profileFromDatabase(profileRow);
  if (user.status !== 'active') return { user, users: [user], data: EMPTY_DATA };

  const entries = await Promise.all(Object.entries(ERP_TABLES).map(async ([collection, table]) => [
    collection,
    await fetchAllRows(table),
  ]));
  let users = [user];
  if (isAdmin(user)) {
    const { data: profiles, error } = await supabase.from('app_profiles').select('*').order('created_at');
  if (error) throw new Error(`Could not load user accounts: ${error.message}`);
    users = profiles.map(profileFromDatabase);
  }
  return { user, users, data: Object.fromEntries(entries) };
}
async function register({ email, password, firstName, lastName }) {
  if (!supabase) {
    return { error: 'Supabase is not configured.' };
  }

  const { error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: {
        first_name: firstName,
        last_name: lastName,
      },
      emailRedirectTo: window.location.origin,
    },
  });

  return error ? { error: error.message } : {};
}
async function signIn({ email, password }) {
  if (!supabase) {
    return { error: 'Supabase is not configured.' };
  }

  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password,
  });

  if (error) {
  const message = error.message.toLowerCase();

  if (message.includes('banned')) {
    return {
      error: 'This account is blocked. Contact an administrator.',
    };
  }

  return { error: error.message };
}

return { user: data.user };
}
async function requestPasswordReset(email) {
  if (!supabase) {
    return { error: 'Supabase is not configured.' };
  }

  const { error } = await supabase.auth.resetPasswordForEmail(
    email.trim(),
    {
      redirectTo: new URL('/main.html', window.location.origin).toString(),
    }
  );

  if (error) {
  const message = error.message.toLowerCase();

  if (message.includes('rate limit')) {
    return {
      error: 'Too many email requests. Please wait a while before trying again.',
    };
  }

  return { error: error.message };
}

return {};
}
async function updatePassword(password) {
  if (!supabase) {
    return { error: 'Supabase is not configured.' };
  }

  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) return { error: sessionError.message };
  if (!sessionData.session) {
    return { error: 'This password-reset link is invalid or expired. Request a new reset email.' };
  }

  const { error } = await supabase.auth.updateUser({
    password,
  });

  return error ? { error: error.message } : {};
}
const MODULES = [
  { id: 'dashboard', label: 'Overview', initials: 'OV' },
  { id: 'customers', label: 'Customers', initials: 'CU', permission: 'customers.view' },
  { id: 'products', label: 'Products', initials: 'PR', permission: 'products.view' },
  { id: 'hr', label: 'Human resources', initials: 'HR', permission: 'hr.view' },
  { id: 'sales', label: 'Sales', initials: 'SA', permission: 'sales.view' },
  { id: 'reports', label: 'Reports', initials: 'RE', permission: 'reports.view' },
  { id: 'users', label: 'Users', initials: 'US', adminOnly: true },
  { id: 'audit', label: 'Audit Log', initials: 'AL', adminOnly: true },
];

function isAdmin(user) {
  return user?.role === 'superadmin' || user?.role === 'admin';
}

function hasPermission(user, permission, users) {
  if (!user) return false;
  if (isAdmin(user)) return true;
  const savedUser = users.find((entry) => entry.email.toLowerCase() === user.email.toLowerCase());
  return Boolean(savedUser?.perms?.includes(permission));
}

function Brand({ compact = false }) {
  return (
    <a className={`brand${compact ? ' brand-compact' : ''}`} href="#home" aria-label="Hope ERP home">
      <span className="brand-mark" aria-hidden="true">H</span>
      <span>Hope, Inc. ERP</span>
    </a>
  );
}

function Alert({ message }) {
  if (!message) return null;
  return <div className={`alert alert-${message.type}`} role="status">{message.text}</div>;
}

function Modal({ title, subtitle, onClose, children, wide = false }) {
  const titleId = useId();
  useEffect(() => {
    function onKeyDown(event) {
      if (event.key === 'Escape') onClose();
    }

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className={`modal${wide ? ' modal-wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header className="modal-header">
          <div>
            <h2 id={titleId}>{title}</h2>
            <p>{subtitle}</p>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Close dialog">×</button>
        </header>
        {children}
      </section>
    </div>
  );
}

function PermanentDeleteModal({ target, onClose, onPreview, onDelete }) {
  const [impact, setImpact] = useState(null);
  const [selectedIds, setSelectedIds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;

    async function loadImpact() {
      try {
        const result = await onPreview(target.table, target.key);
        if (!active) return;
        if (result?.error) {
          setError(result.error);
        } else if (!result?.root || !Array.isArray(result.records)) {
          setError('Could not load the records affected by this deletion.');
        } else {
          setImpact(result);
          setSelectedIds(result.records.map((record) => record.id));
        }
      } catch (loadError) {
        if (active) setError(loadError.message || 'Could not load deletion details.');
      } finally {
        if (active) setLoading(false);
      }
    }

    loadImpact();
    return () => {
      active = false;
    };
  }, [target.table, target.key]);

  function close() {
    if (!deleting) onClose();
  }

  function toggleRecord(id) {
    setSelectedIds((current) => current.includes(id)
      ? current.filter((selectedId) => selectedId !== id)
      : [...current, id]);
  }

  async function confirmDelete() {
    if (!impact || selectedIds.length !== impact.records.length) return;

    setDeleting(true);
    setError('');
    try {
      const result = await onDelete(target.table, target.key, selectedIds);
      if (result?.error) {
        setError(result.error);
        return;
      }
      onClose();
    } catch (deleteError) {
      setError(deleteError.message || 'Could not permanently delete this record.');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Modal
      title="Permanently delete record?"
      subtitle={target.label}
      onClose={close}
      wide
    >
      <div className="modal-body">
        <Alert message={error ? { type: 'error', text: error } : null} />
        {loading ? (
          <p role="status">Checking related records...</p>
        ) : impact ? (
          <>
            <p className="delete-impact-summary">
              This permanently deletes {impact.root.label} and its related records. This action cannot be undone.
            </p>
            <div className="delete-impact-actions">
              <span>{selectedIds.length} of {impact.records.length} related items selected</span>
              <button
                className="text-button"
                type="button"
                onClick={() => setSelectedIds(
                  selectedIds.length === impact.records.length
                    ? []
                    : impact.records.map((record) => record.id),
                )}
                disabled={deleting}
              >
                {selectedIds.length === impact.records.length ? 'Deselect all' : 'Select all'}
              </button>
            </div>
            <ul className="delete-impact-list">
              {impact.records.map((record) => (
                <li key={record.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(record.id)}
                      onChange={() => toggleRecord(record.id)}
                      disabled={deleting}
                    />
                    <span>
                      {record.label}
                      <small>
                        {record.table}{record.count ? ` · ${record.count} records` : ''}
                      </small>
                    </span>
                  </label>
                </li>
              ))}
              {!impact.records.length && <li>No related records will be deleted.</li>}
            </ul>
          </>
        ) : null}
        <div className="modal-actions">
          <button className="button button-outline" type="button" onClick={close} disabled={deleting}>
            Cancel
          </button>
          <button
            className="button button-danger"
            type="button"
            onClick={confirmDelete}
            disabled={loading || !impact || selectedIds.length !== impact.records.length || deleting}
          >
            {deleting ? 'Deleting...' : 'Permanently delete'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function PasswordField({ id, label, value, onChange, autoComplete = 'new-password', minLength, helpText }) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="form-group">
      <label htmlFor={id}>{label}</label>
      <div className="password-input">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          minLength={minLength}
          autoComplete={autoComplete}
          value={value}
          onChange={onChange}
          required
        />
        <button
          className="password-toggle"
          type="button"
          aria-controls={id}
          aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
          aria-pressed={visible}
          onClick={() => setVisible((current) => !current)}
        >
          {visible ? 'Hide' : 'Show'}
        </button>
      </div>
      {helpText && <small className="form-help">{helpText}</small>}
    </div>
  );
}

function RegisterModal({ onClose, onRegister }) {
  const [message, setMessage] = useState(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setMessage(null);

    if (!email.trim()) {
      setMessage({ type: 'error', text: 'EMAIL IS REQUIRED' });
      return;
    }

    if (!event.currentTarget.checkValidity()) {
      event.currentTarget.reportValidity();
      return;
    }

    setBusy(true);

    try {
      const result = await onRegister({
        email: email.trim(),
        password,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
      });

      if (result.error) {
        setMessage({ type: 'error', text: result.error });
      } else {
        setMessage({
          type: 'success',
          text: 'Check your email to confirm your account. An administrator must approve your access before you can use the workspace.',
        });

        setEmail('');
        setPassword('');
        setFirstName('');
        setLastName('');
      }
    } catch (error) {
      setMessage({
        type: 'error',
        text: error.message || 'The request could not be completed.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Create account"
      subtitle="Create your Hope, Inc. ERP account"
      onClose={onClose}
    >
      <form className="modal-body" onSubmit={submit} noValidate>
        <Alert message={message} />

        <div className="role-note">
          New accounts are created as <strong>User</strong> and remain pending
          until approved.
        </div>

        <div className="form-row">
          <div className="form-group">
            <label htmlFor="regFirstName">First name</label>
            <input
              id="regFirstName"
              value={firstName}
              onChange={(event) => setFirstName(event.target.value)}
              required
            />
          </div>

          <div className="form-group">
            <label htmlFor="regLastName">Last name</label>
            <input
              id="regLastName"
              value={lastName}
              onChange={(event) => setLastName(event.target.value)}
              required
            />
          </div>
        </div>

        <div className="form-group">
          <label htmlFor="regEmail">Email address</label>
          <input
            id="regEmail"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
        </div>

        <PasswordField
          id="regPassword"
          label="Password"
          minLength="8"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />

        <button
          className="button button-primary button-full"
          type="submit"
          disabled={busy}
        >
          {busy ? 'Please wait…' : 'Create account'}
        </button>
      </form>
    </Modal>
  );
}
function LoginModal({ onClose, onSignIn, onRequestReset }) {
  const [message, setMessage] = useState(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const superadminEmail = 'johnjefferson.leonardo@gmail.com';

  async function submit(event) {
    event.preventDefault();
    setMessage(null);

    if (!email.trim()) {
      setMessage({ type: 'error', text: 'EMAIL IS REQUIRED' });
      return;
    }

    if (!event.currentTarget.checkValidity()) {
      event.currentTarget.reportValidity();
      return;
    }

    setBusy(true);

    try {
      const result = await onSignIn({ email, password });

      if (result.error) {
        setMessage({ type: 'error', text: result.error });
      } else {
        onClose();
      }
    } catch (error) {
      setMessage({
        type: 'error',
        text: error.message || 'Sign-in could not be completed.',
      });
    } finally {
      setBusy(false);
    }
  }
async function handleForgotPassword() {
  if (!email.trim()) {
    setMessage({
      type: 'error',
      text: 'Please enter your email address first.',
    });
    return;
  }

  setBusy(true);
  setMessage(null);

  try {
    const result = await onRequestReset(email);

    if (result.error) {
      setMessage({ type: 'error', text: result.error });
    } else {
      setMessage({
        type: 'success',
        text: 'If an account exists with that email, a password-reset link will be sent.',
      });
    }
  } catch (error) {
    setMessage({
      type: 'error',
      text: error.message || 'Could not send the reset email.',
    });
  } finally {
    setBusy(false);
  }
}
  return (
    <Modal
      title="Welcome Back"
      subtitle="Sign in to your account"
      onClose={onClose}
    >
      <form className="modal-body" onSubmit={submit} noValidate>
        <Alert message={message} />

        <div className="role-note">
          <strong>Initial Superadmin account</strong>
          <p>Account: Hope, Inc. Superadmin</p>
          <p>Email: {superadminEmail}</p>
          <p>
            Password: The password you chose when registering this email.
            It is not stored or displayed by the website.
          </p>

          <button
            className="button button-outline button-full"
            type="button"
            onClick={() => setEmail(superadminEmail)}
          >
            Use this email
          </button>
        </div>

        <div className="form-group">
          <label htmlFor="loginEmail">Email Address</label>
          <input
            id="loginEmail"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
        </div>

        <PasswordField
          id="loginPassword"
          label="Password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />

        <button
          className="button button-primary button-full"
          type="submit"
          disabled={busy}
        >
          {busy ? 'Please wait...' : 'Sign In'}
        </button>

        <button
          className="button button-ghost button-full"
          type="button"
          onClick={handleForgotPassword}
          disabled={busy}
        >
          Forgot Password?
        </button>
      </form>
    </Modal>
  );
}
function ResetPasswordModal({ onUpdatePassword, onClose }) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setMessage(null);

    if (password.length < 8) {
      setMessage({
        type: 'error',
        text: 'Password must be at least 8 characters.',
      });
      return;
    }

    if (password !== confirmPassword) {
      setMessage({
        type: 'error',
        text: 'Passwords do not match.',
      });
      return;
    }

    setBusy(true);

    try {
      const result = await onUpdatePassword(password);

      if (result.error) {
        setMessage({ type: 'error', text: result.error });
      } else {
        setMessage({
          type: 'success',
          text: 'Your password has been updated successfully.',
        });
      }
    } catch (error) {
      setMessage({
        type: 'error',
        text: error.message || 'Could not update your password.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Reset Password"
      subtitle="Enter your new password below."
      onClose={onClose}
    >
      <form className="modal-body" onSubmit={submit}>
        <Alert message={message} />

        <PasswordField
          id="newPassword"
          label="New Password"
          minLength="8"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />

        <PasswordField
          id="confirmNewPassword"
          label="Confirm New Password"
          minLength="8"
          value={confirmPassword}
          onChange={(event) => setConfirmPassword(event.target.value)}
        />

        <button
          className="button button-primary button-full"
          type="submit"
          disabled={busy}
        >
          {busy ? 'Please wait...' : 'Update Password'}
        </button>
      </form>
    </Modal>
  );
}
function CustomerModal({ customer, error, onClearError, onClose, onSave }) {
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [form, setForm] = useState({
    custNo: customer?.custNo || '',
    custName: customer?.custName || '',
    address: customer?.address || '',
    payterms: customer?.payterms || '',
  });

  function update(event) {
    setMessage('');
    onClearError();
    setForm((current) => ({ ...current, [event.target.name]: event.target.value }));
  }

   async function submit(event) {
    event.preventDefault();

    if (saving) return;
    setSaving(true);

    try {
      const cleaned = Object.fromEntries(
        Object.entries(form).map(([key, value]) => [key, value.trim()])
      );
      const result = await onSave(cleaned);
      if (result?.error) setMessage(result.error);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={customer ? 'Edit customer' : 'Add customer'}
      subtitle={customer ? 'Update customer details' : 'Enter customer details'}
      onClose={onClose}
    >
      <form className="modal-body" onSubmit={submit}>
        <Alert message={message || error ? { type: 'error', text: message || error } : null} />
        <div className="form-group">
          <label htmlFor="custNo">Customer number</label>
          {customer
            ? <input id="custNo" name="custNo" value={form.custNo} onChange={update} readOnly required maxLength={5} />
            : <p className="form-help">Assigned automatically when the customer is saved (C0001, C0002, ...).</p>}
        </div>
        <div className="form-group">
          <label htmlFor="custName">Company name</label>
          <input id="custName" name="custName" value={form.custName} onChange={update} autoFocus required maxLength={20} />
        </div>
        <div className="form-group">
          <label htmlFor="custAddress">Address</label>
          <input id="custAddress" name="address" value={form.address} onChange={update} required />
        </div>
        <div className="form-group">
          <label htmlFor="custPayterms">Payment terms</label>
          <select id="custPayterms" name="payterms" value={form.payterms} onChange={update} required>
            <option value="">Select payment terms</option>
            <option value="COD">COD</option>
            <option value="30D">30D</option>
            <option value="45D">45D</option>
          </select>
        </div>
        <div className="modal-actions">
          <button className="button button-outline" type="button" onClick={onClose}>Cancel</button>
          <button className="button button-primary" type="submit" disabled={saving}>
            {saving ? 'Saving...' : customer ? 'Update customer' : 'Save customer'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function LandingPage({ openAuth }) {
  const features = [
    { initials: 'CU', title: 'Customer management', description: 'Track customer relationships, addresses, and payment terms in one place.' },
    { initials: 'PR', title: 'Product management', description: 'Maintain your product catalog, units, and pricing history.' },
    { initials: 'HR', title: 'Human resources', description: 'Manage employees, positions, departments, and employment history.' },
    { initials: 'SA', title: 'Sales management', description: 'Process sales transactions, orders, line items, and reports.' },
  ];

  return (
    <div className="landing-page" id="home">
      <header className="landing-header">
        <Brand />
        <div className="header-actions">
          <button className="button button-ghost" onClick={() => openAuth('login')}>Sign in</button>
          <button className="button button-primary" onClick={() => openAuth('register')}>Get started</button>
        </div>
      </header>
      <div className="local-demo-warning" role="note">Supabase Auth and database policies protect company records. New accounts need email confirmation and administrator approval.</div>

      <main>
        <section className="hero section-container">
          <div className="hero-copy">
            <span className="eyebrow"><span className="eyebrow-dot" /> Enterprise resource planning</span>
            <h1>One platform.<br /><span>Every part of your business.</span></h1>
            <p>Bring customer management, products, people, and sales together in a clear, connected workspace.</p>
            <div className="hero-actions">
              <button className="button button-primary button-large" onClick={() => openAuth('login')}>Sign in to your workspace <span aria-hidden="true">→</span></button>
              <button className="button button-outline button-large" onClick={() => openAuth('register')}>Create an account</button>
            </div>
            <p className="hero-caption">A practical workspace for the way your team works.</p>
          </div>
          <div className="preview-card" aria-label="Preview of the ERP dashboard">
            <div className="preview-topbar">
              <div className="preview-controls"><span /><span /><span /></div>
              <span>HOPE / WORKSPACE</span>
              <span className="preview-avatar">H</span>
            </div>
            <div className="preview-content">
              <div className="preview-heading"><div><span className="preview-kicker">CONNECTED OPERATIONS</span><strong>Your business overview</strong></div><span className="preview-badge">SECURE ACCESS</span></div>
              <div className="preview-stats">
                <div><span>Account roles</span><strong>Managed</strong><small>Protected admin access</small></div>
                <div><span>ERP records</span><strong>Connected</strong><small>Supabase tables</small></div>
              </div>
              <div className="preview-list">
                <div className="preview-list-heading"><strong>Workspace modules</strong><span>One source of truth</span></div>
                <div><span className="preview-initial">PR</span><span>Products &amp; pricing<small>Effective-dated price history</small></span><i>Connected</i></div>
                <div><span className="preview-initial preview-initial-alt">HR</span><span>People &amp; departments<small>Employee job history</small></span><i>Connected</i></div>
                <div><span className="preview-initial preview-initial-third">SA</span><span>Sales management<small>Transactions and line items</small></span><i>Connected</i></div>
              </div>
            </div>
            <div className="preview-footer"><span className="status-dot" /> All systems ready <span>Secure workspace</span></div>
          </div>
        </section>

        <section className="features-section">
          <div className="section-container">
            <div className="section-heading">
              <span className="section-kicker">CONNECTED OPERATIONS</span>
              <h2>The essentials, working together.</h2>
              <p>Keep daily work organized across the teams that move your business forward.</p>
            </div>
            <div className="feature-grid">
              {features.map((feature) => (
                <article className="feature-card" key={feature.title}>
                  <span className="feature-icon">{feature.initials}</span>
                  <h3>{feature.title}</h3>
                  <p>{feature.description}</p>
                  <span className="feature-arrow" aria-hidden="true">↗</span>
                </article>
              ))}
            </div>
          </div>
        </section>
      </main>
      <footer className="landing-footer">
        <Brand compact />
        <span>© 2026 Hope, Inc. ERP · All rights reserved.</span>
      </footer>
    </div>
  );
}

function Overview({ user, users, data, onNavigate }) {
  const message = {
    superadmin: 'You have full access to every module and account.',
    admin: 'You can manage most modules and user rights, except Superadmin accounts.',
    user: 'You can use the modules an admin has assigned to you.',
  }[user.role];

  return (
    <>
      <section className="welcome-panel">
        <div>
          <span className="section-kicker">YOUR WORKSPACE</span>
          <h2>Welcome back, {user.firstName || 'User'}.</h2>
          <p>{message}</p>
        </div>
        <span className="welcome-mark" aria-hidden="true">H</span>
      </section>
      <div className="stats-grid">
        {hasPermission(user, 'customers.view', users) && <article className="stat-card"><span className="stat-label">Active customers</span><strong>{data.customers.filter((customer) => !customer.isDeleted).length}</strong><span className="stat-foot"><span className="status-dot" /> Live database records</span></article>}
        {hasPermission(user, 'products.view', users) && <article className="stat-card"><span className="stat-label">Active products</span><strong>{data.products.filter((product) => !product.isDeleted).length}</strong><span className="stat-foot">Product catalog</span></article>}
        {hasPermission(user, 'hr.view', users) && <article className="stat-card"><span className="stat-label">Active employees</span><strong>{data.employees.filter((employee) => !employee.isDeleted && !employee.sepDate).length}</strong><span className="stat-foot">No separation date</span></article>}
        {hasPermission(user, 'sales.view', users) && <article className="stat-card"><span className="stat-label">Sales transactions</span><strong>{data.sales.filter((sale) => !sale.isDeleted).length}</strong><span className="stat-foot">Active transactions</span></article>}
        <article className="stat-card"><span className="stat-label">Your role</span><strong className="stat-role">{user.role}</strong><span className="stat-foot">Managed access</span></article>
      </div>
      <section className="content-panel">
        <div className="panel-heading"><div><h3>Quick access</h3><p>Jump into a workspace module.</p></div></div>
        <div className="quick-access-grid">
          {MODULES.filter((module) => (!module.adminOnly || isAdmin(user))
            && (!module.permission || hasPermission(user, module.permission, users)))
            .map((module) => (
              <button className="quick-access-card" key={module.id} onClick={() => onNavigate(module.id)}>
                <span className="feature-icon">{module.initials}</span>
                <span><strong>{module.label}</strong><small>Open module <span aria-hidden="true">→</span></small></span>
              </button>
            ))}
        </div>
      </section>
    </>
  );
}

function CustomersPage({ user, users, customers, onSave, onChangeState, onDeletePreview, onPermanentDelete }) {
  const admin = isAdmin(user);
  const canAdd = hasPermission(user, 'customers.add', users);
  const canEdit = hasPermission(user, 'customers.edit', users);
  const canDelete = hasPermission(user, 'customers.delete', users);
  const [filter, setFilter] = useState('active');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [error, setError] = useState('');

  const filteredCustomers = useMemo(() => {
    let result = customers;
    if (!admin || filter === 'active') result = result.filter((customer) => !customer.isDeleted);
    else if (filter === 'inactive') result = result.filter((customer) => customer.isDeleted);
    const query = search.trim().toLowerCase();
    if (query) {
      result = result.filter((customer) =>
        [customer.custNo, customer.custName, customer.address, customer.payterms]
          .some((value) => String(value || '').toLowerCase().includes(query)),
      );
    }
    return result;
  }, [admin, customers, filter, search]);

  async function save(form) {
    const result = await onSave(form, editing?.custNo);
    if (result.error) {
      setError(result.error);
      return result;
    }
    setEditing(null);
    setError('');
    return {};
  }

  function openForm(customer = null) {
    setEditing(customer || {});
    setError('');
  }

  return (
    <section className="content-panel customers-panel">
      <div className="module-toolbar">
        <div>
          <span className="section-kicker">DIRECTORY</span>
          <h2>Customers</h2>
          <p>Manage customer records and payment terms.</p>
        </div>
        <div className="toolbar-actions">
          <label className="search-field">
            <span className="sr-only">Search customers</span>
            <span className="search-icon" aria-hidden="true">⌕</span>
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search customers" />
{search && (
  <button
    type="button"
    className="table-action"
    onClick={() => setSearch('')}
    aria-label="Clear customer search"
  >
    Clear
  </button>
)}
          </label>
          {canAdd && <button className="button button-primary" onClick={() => openForm()}>＋ Add customer</button>}
        </div>
      </div>

      <div className="table-controls">
        <div className="filter-tabs" role="tablist" aria-label="Customer status">
          <button className={filter === 'active' ? 'active' : ''} onClick={() => setFilter('active')} role="tab" aria-selected={filter === 'active'}>
            Active <span>{customers.filter((customer) => !customer.isDeleted).length}</span>
          </button>
          {admin && (
            <>
              <button className={filter === 'inactive' ? 'active' : ''} onClick={() => setFilter('inactive')} role="tab" aria-selected={filter === 'inactive'}>
                Inactive <span>{customers.filter((customer) => customer.isDeleted).length}</span>
              </button>
              <button className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')} role="tab" aria-selected={filter === 'all'}>
                All <span>{customers.length}</span>
              </button>
            </>
          )}
        </div>
        <span className="result-count">{filteredCustomers.length} {filteredCustomers.length === 1 ? 'record' : 'records'}</span>
      </div>

      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>Customer no.</th>
              <th>Company name</th>
              <th>Address</th>
              <th>Payment terms</th>
              {admin && <th>Status</th>}
              {admin && <th>Last updated</th>}
              {(canEdit || canDelete || admin) && <th><span className="sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody>
            {filteredCustomers.map((customer) => (
              <tr className={customer.isDeleted ? 'deleted-row' : ''} key={customer.custNo}>
                <td><span className="customer-number">{customer.custNo}</span></td>
                <td className="company-cell">{customer.custName}</td>
                <td>{customer.address}</td>
                <td>{customer.payterms}</td>
                {admin && <td><span className={`status-badge ${customer.isDeleted ? 'status-inactive' : 'status-active'}`}>{customer.isDeleted ? 'Inactive' : 'Active'}</span></td>}
                {admin && <td className="stamp-cell">{customer.stamp}</td>}
                {(canEdit || canDelete || admin) && (
                  <td>
                    <div className="row-actions">
                      {customer.isDeleted
                        ? admin && <button className="table-action" onClick={() => onChangeState(customer.custNo, false, 'RESTORED')}>Restore</button>
                        : canEdit && <button className="table-action" onClick={() => openForm(customer)}>Edit</button>}
                      {!customer.isDeleted && canDelete && (
                        <button
                          className="table-action table-action-danger"
                          onClick={() => {
                            if (window.confirm('Mark this customer as inactive? An admin can restore it later.')) {
                              onChangeState(customer.custNo, true, 'DELETED');
                            }
                          }}
                        >
                          Delete
                        </button>
                      )}
                      {canDelete && (
                        <button className="table-action table-action-danger" onClick={() => setDeleting({
                          table: 'customer',
                          key: { custno: customer.custNo },
                          label: customer.custName || customer.custNo,
                        })}>
                          Delete permanently
                        </button>
                      )}
                    </div>
                  </td>
                )}
              </tr>
            ))}
            {filteredCustomers.length === 0 && (
              <tr><td className="empty-state" colSpan={admin ? 7 : canEdit || canDelete ? 5 : 4}>No customers match your filters.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {editing !== null && (
        <CustomerModal
          customer={editing.custNo ? editing : null}
          error={error}
          onClearError={() => setError('')}
          onClose={() => {
          setEditing(null);
          window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          onSave={save}
        />
      )}
      {deleting && <PermanentDeleteModal target={deleting} onClose={() => setDeleting(null)} onPreview={onDeletePreview} onDelete={onPermanentDelete} />}
    </section>
  );
}

const COLLECTIONS = {
  products: {
    label: 'Products', singular: 'product', permission: 'products',
    key: ['prodCode'], fields: [
      { key: 'prodCode', label: 'Product code', generated: true, generatedHelp: 'Assigned automatically when the product is saved (P0001, P0002, ...).' }, { key: 'description', label: 'Description' },
      { key: 'unit', label: 'Unit' },
    ],
  },
  prices: {
    label: 'Price history', singular: 'price', permission: 'products',
    key: ['prodCode', 'effDate'], fields: [
      { key: 'prodCode', label: 'Product', type: 'select', source: 'products', sourceKey: 'prodCode', sourceLabel: 'description' },
      { key: 'effDate', label: 'Effective date', type: 'date' }, { key: 'unitPrice', label: 'Unit price', type: 'number' },
    ],
  },
  employees: {
    label: 'Employees', singular: 'employee', permission: 'hr.emp',
    key: ['empNo'], fields: [
      { key: 'empNo', label: 'Employee no.', generated: true, generatedHelp: 'Assigned automatically when the employee is saved.' }, { key: 'firstName', label: 'First name' },
      { key: 'lastName', label: 'Last name' }, { key: 'gender', label: 'Gender' },
      { key: 'birthDate', label: 'Birth date', type: 'date' }, { key: 'hireDate', label: 'Hire date', type: 'date' },
      { key: 'sepDate', label: 'Separation date', type: 'date', optional: true },
    ],
  },
  jobs: {
    label: 'Jobs', singular: 'job', permission: 'hr.job',
    key: ['jobCode'], fields: [{ key: 'jobCode', label: 'Job code' }, { key: 'jobDesc', label: 'Job title' }],
  },
  departments: {
    label: 'Departments', singular: 'department', permission: 'hr.dept',
    key: ['deptCode'], fields: [{ key: 'deptCode', label: 'Department code' }, { key: 'deptName', label: 'Department name' }],
  },
  jobHistory: {
    label: 'Job history', singular: 'job history record', permission: 'hr.jh',
    key: ['empNo', 'jobCode', 'effDate'], fields: [
      { key: 'empNo', label: 'Employee', type: 'select', source: 'employees', sourceKey: 'empNo', sourceLabel: 'firstName' },
      { key: 'jobCode', label: 'Job', type: 'select', source: 'jobs', sourceKey: 'jobCode', sourceLabel: 'jobDesc' },
      { key: 'deptCode', label: 'Department', type: 'select', source: 'departments', sourceKey: 'deptCode', sourceLabel: 'deptName' },
      { key: 'effDate', label: 'Effective date', type: 'date' }, { key: 'salary', label: 'Salary', type: 'number' },
    ],
  },
  sales: {
    label: 'Transactions', singular: 'sale', permission: 'sales',
    key: ['transNo'], fields: [
      { key: 'transNo', label: 'Transaction no.', generated: true, generatedHelp: 'Assigned automatically when the transaction is saved (TR000009, TR000010, ...).' }, { key: 'salesDate', label: 'Sales date', type: 'date' },
      { key: 'custNo', label: 'Customer', type: 'select', source: 'customers', sourceKey: 'custNo', sourceLabel: 'custName' },
      { key: 'empNo', label: 'Sales employee', type: 'select', source: 'employees', sourceKey: 'empNo', sourceLabel: 'firstName' },
    ],
  },
  saleDetails: {
    label: 'Sale items', singular: 'sale item', permission: 'sales.detail',
    key: ['transNo', 'prodCode'], fields: [
      { key: 'transNo', label: 'Transaction', type: 'select', source: 'sales', sourceKey: 'transNo', sourceLabel: 'transNo' },
      { key: 'prodCode', label: 'Product', type: 'select', source: 'products', sourceKey: 'prodCode', sourceLabel: 'description' },
      { key: 'quantity', label: 'Quantity', type: 'number' },
    ],
  },
};

const SECTION_TABS = {
  products: ['products', 'prices'],
  hr: ['employees', 'jobs', 'departments', 'jobHistory'],
  sales: ['sales', 'saleDetails'],
};

function recordKey(record, collection) {
  return COLLECTIONS[collection].key.map((key) => record[key]).join('|');
}

function recordDatabaseKey(record, collection) {
  return Object.fromEntries(ERP_TABLES[collection].keys.map((field) => [
    field,
    record[DATABASE_FIELD_NAMES[field] || field],
  ]));
}

function RecordModal({ collection, record, data, customers, error, onClearError, onClose, onSave }) {
  const config = COLLECTIONS[collection];
  const formRef = useRef(null);

  useEffect(() => {
    const firstField = formRef.current?.querySelector(
      'input:not([readonly]), select, textarea'
    );
    firstField?.focus();
  }, []);
  const [form, setForm] = useState(() => Object.fromEntries(
    config.fields.map((field) => [field.key, record?.[field.key] ?? '']),
  ));
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const update = (event) => {
    setMessage('');
    onClearError();
    setForm((current) => ({ ...current, [event.target.name]: event.target.value }));
  };
  const sources = { ...data, customers };

  async function submit(event) {
  event.preventDefault();

  if (saving) return;

  setSaving(true);

  try {
    const result = await onSave(form);
    if (result.error) setMessage(result.error);
    else onClose();
  } finally {
    setSaving(false);
  }
}

  return (
    <Modal title={`${record ? 'Edit' : 'Add'} ${config.singular}`} subtitle="Keep your workspace records up to date." onClose={onClose} wide>
      <form ref={formRef} className="modal-body" onSubmit={submit}>
        <Alert message={message || error ? { type: 'error', text: message || error } : null} />
        <div className="record-form-grid">
          {config.fields.map((field) => {
            const options = field.source ? (sources[field.source] || []).filter((item) => !item.isDeleted) : [];
            const fieldOptions = field.type === 'select' && record?.[field.key] && !options.some((item) => item[field.sourceKey] === record[field.key])
              ? [{ [field.sourceKey]: record[field.key], [field.sourceLabel]: record[field.key] }, ...options]
              : options;
            return (
              <div className="form-group" key={field.key}>
                <label htmlFor={`record-${field.key}`}>{field.label}</label>
                {field.generated && !record ? (
                  <p className="form-help">{field.generatedHelp || 'Assigned automatically when saved.'}</p>
                ) : field.type === 'select' ? (
                  <select id={`record-${field.key}`} name={field.key} value={form[field.key]} onChange={update} required>
                            <option value="">Select {field.label.toLowerCase()}</option>
                    {fieldOptions.map((option) => (
                      <option key={option[field.sourceKey]} value={option[field.sourceKey]}>
                        {option[field.sourceKey]} — {option[field.sourceLabel]}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id={`record-${field.key}`}
                    name={field.key}
                    autoFocus
                    type={field.type || 'text'}
                    min={field.type === 'number' ? '0' : undefined}
                    step={field.type === 'number' ? 'any' : undefined}
                    readOnly={Boolean(record && config.key.includes(field.key))}
                    value={form[field.key]}
                    onChange={update}
                    required={!field.optional}
                  />
                )}
              </div>
            );
          })}
        </div>
        <div className="modal-actions">
          <button className="button button-outline" type="button" onClick={onClose}>Cancel</button>
          <button className="button button-primary" type="submit" disabled={saving}>
            {saving ? 'Saving...' : record ? 'Save changes' : 'Add record'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function RecordsPage({ section, user, users, data, customers, onSave, onChangeState, onDeletePreview, onPermanentDelete }) {
  const [collection, setCollection] = useState(SECTION_TABS[section][0]);
  const [filter, setFilter] = useState('active');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [error, setError] = useState('');
  const config = COLLECTIONS[collection];
  const actionPermissions = {
    products: { add: 'products.add', edit: 'products.edit', delete: 'products.delete' },
    prices: { add: 'products.priceAdd', edit: 'products.priceEdit', delete: 'products.priceDelete' },
    employees: { add: 'hr.empAdd', edit: 'hr.empEdit', delete: 'hr.empDelete' },
    jobs: { add: 'hr.jobAdd', edit: 'hr.jobEdit', delete: 'hr.jobDelete' },
    departments: { add: 'hr.deptAdd', edit: 'hr.deptEdit', delete: 'hr.deptDelete' },
    jobHistory: { add: 'hr.jhAdd', edit: 'hr.jhEdit', delete: 'hr.jhDelete' },
    sales: { add: 'sales.add', edit: 'sales.edit', delete: 'sales.delete' },
    saleDetails: { add: 'sales.detailAdd', edit: 'sales.detailEdit', delete: 'sales.detailDelete' },
  }[collection];
  const canAdd = hasPermission(user, actionPermissions.add, users);
  const canEdit = hasPermission(user, actionPermissions.edit, users);
  const canDelete = hasPermission(user, actionPermissions.delete, users);
  const records = data[collection] || [];
  const filtered = records.filter((record) => {
    if (!isAdmin(user) && record.isDeleted) return false;
    if (filter === 'active' && record.isDeleted) return false;
    if (filter === 'inactive' && !record.isDeleted) return false;
    const query = search.trim().toLowerCase();
    return !query || config.fields.some((field) => String(record[field.key] ?? '').toLowerCase().includes(query));
  });

  async function save(form) {
    const result = await onSave(collection, form, editing ? recordKey(editing, collection) : null);
    if (result.error) setError(result.error);
    else { setEditing(null); setModalOpen(false); setError(''); }
  }

  return (
    <>
      <section className="content-panel records-panel">
        <div className="module-toolbar">
          <div><span className="section-kicker">WORKSPACE MODULE</span><h2>{config.label}</h2><p>Search, maintain, and review {config.label.toLowerCase()}.</p></div>
          <div className="toolbar-actions">
            <label className="search-field"><span className="sr-only">Search records</span><span className="search-icon" aria-hidden="true">⌕</span>
              <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={`Search ${config.label.toLowerCase()}`} />
            </label>
            {canAdd && <button className="button button-primary" onClick={() => { setEditing(null); setModalOpen(true); setError(''); }}>＋ Add {config.singular}</button>}
          </div>
        </div>
        <div className="module-tabs" role="tablist" aria-label={`${section} records`}>
          {SECTION_TABS[section].filter((tab) => tab !== 'jobHistory' || hasPermission(user, 'hr.jhView', users))
            .filter((tab) => tab !== 'saleDetails' || hasPermission(user, 'sales.detailView', users))
            .map((tab) => <button key={tab} role="tab" aria-selected={collection === tab} className={collection === tab ? 'active' : ''} onClick={() => { setCollection(tab); setFilter('active'); setSearch(''); setEditing(null); }}>{COLLECTIONS[tab].label}</button>)}
        </div>
        <div className="table-controls">
          <div className="filter-tabs" role="tablist" aria-label="Record status">
            <button className={filter === 'active' ? 'active' : ''} onClick={() => setFilter('active')}>Active <span>{records.filter((record) => !record.isDeleted).length}</span></button>
            {isAdmin(user) && <><button className={filter === 'inactive' ? 'active' : ''} onClick={() => setFilter('inactive')}>Inactive <span>{records.filter((record) => record.isDeleted).length}</span></button><button className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>All <span>{records.length}</span></button></>}
          </div>
          <span className="result-count">{filtered.length} {filtered.length === 1 ? 'record' : 'records'}</span>
        </div>
        <div className="table-scroll"><table className="data-table">
          <thead><tr>{config.fields.map((field) => <th key={field.key}>{field.label}</th>)}{isAdmin(user) && <th>Status</th>}{(canEdit || canDelete || isAdmin(user)) && <th>Actions</th>}</tr></thead>
          <tbody>
            {filtered.map((record) => (
              <tr className={record.isDeleted ? 'deleted-row' : ''} key={recordKey(record, collection)}>
                {config.fields.map((field) => <td key={field.key}>{field.type === 'number' ? Number(record[field.key]).toLocaleString() : record[field.key] || '—'}</td>)}
                {isAdmin(user) && <td><span className={`status-badge ${record.isDeleted ? 'status-inactive' : 'status-active'}`}>{record.isDeleted ? 'Inactive' : 'Active'}</span></td>}
                {(canEdit || canDelete || isAdmin(user)) && <td><div className="row-actions">
                  {record.isDeleted ? isAdmin(user) && <button className="table-action" onClick={() => onChangeState(collection, recordKey(record, collection), false)}>Restore</button>
                    : canEdit && <button className="table-action" onClick={() => { setEditing(record); setModalOpen(true); setError(''); }}>Edit</button>}
                  {!record.isDeleted && canDelete && <button className="table-action table-action-danger" onClick={() => window.confirm(`Mark this ${config.singular} inactive?`) && onChangeState(collection, recordKey(record, collection), true)}>Delete</button>}
                  {canDelete && <button className="table-action table-action-danger" onClick={() => setDeleting({
                    table: ERP_TABLES[collection].name,
                    key: recordDatabaseKey(record, collection),
                    label: `${config.singular} ${recordKey(record, collection)}`,
                  })}>Delete permanently</button>}
                </div></td>}
              </tr>
            ))}
            {!filtered.length && <tr><td className="empty-state" colSpan={config.fields.length + (isAdmin(user) ? 2 : canEdit || canDelete ? 1 : 0)}>No records match your filters.</td></tr>}
          </tbody>
        </table></div>
      </section>
      {modalOpen && <RecordModal collection={collection} record={editing} data={data} customers={customers} error={error} onClearError={() => setError('')} onClose={() => {setEditing(null); setModalOpen(false); window.scrollTo({ top: 0, behavior: 'smooth' }); }} onSave={save} />}
      {deleting && <PermanentDeleteModal target={deleting} onClose={() => setDeleting(null)} onPreview={onDeletePreview} onDelete={onPermanentDelete} />}
    </>
  );
}

const REPORTS = [
  { id: 'topCustomers', label: 'Top Customers', permission: 'reports.topCustomers' },
  { id: 'productMaster', label: 'Product Master List', permission: 'reports.productMaster' },
  { id: 'topProducts', label: 'Top Products', permission: 'reports.topProducts' },
  { id: 'activeEmployees', label: 'Active Employees', permission: 'reports.activeEmployees' },
  { id: 'allEmployees', label: 'All Employees', permission: 'reports.allEmployees' },
  { id: 'empJobHistory', label: 'Employee Job History', permission: 'reports.empJobHistory' },
  { id: 'topSales', label: 'Top Sales', permission: 'reports.topSales' },
];

function ReportsPage({ user, users, data, customers }) {
  const availableReports = REPORTS.filter((report) => hasPermission(user, report.permission, users));
  const [reportId, setReportId] = useState(availableReports[0]?.id || '');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [topN, setTopN] = useState('10');
  const [selectedEmployee, setSelectedEmployee] = useState('');
  const report = availableReports.find((item) => item.id === reportId) || availableReports[0];
  const activeSales = data.sales.filter((sale) => !sale.isDeleted && sale.salesDate >= (from || '') && sale.salesDate <= (to || '9999-12-31'));
  const lineValue = (sale, detail) => {
    const prices = data.prices.filter((price) => price.prodCode === detail.prodCode && !price.isDeleted && price.effDate <= sale.salesDate).sort((a, b) => b.effDate.localeCompare(a.effDate));
    return Number(detail.quantity) * Number(prices[0]?.unitPrice || 0);
  };
  const saleValue = (sale) => data.saleDetails.filter((detail) => detail.transNo === sale.transNo && !detail.isDeleted).reduce((sum, detail) => sum + lineValue(sale, detail), 0);
  let rows = [];
  let headers = [];
  if (report?.id === 'topCustomers') {
    headers = ['Rank', 'Customer no.', 'Customer', 'Transactions', 'Sales total'];
    rows = customers.filter((customer) => !customer.isDeleted).map((customer) => {
      const sales = activeSales.filter((sale) => sale.custNo === customer.custNo);
      return [customer.custNo, customer.custName, sales.length, sales.reduce((sum, sale) => sum + saleValue(sale), 0)];
    }).filter((row) => row[2] > 0).sort((a, b) => b[3] - a[3]).slice(0, Number(topN) || 10)
      .map((row, index) => [index + 1, ...row]);
  } else if (report?.id === 'productMaster') {
    headers = ['Product code', 'Description', 'Unit', 'Latest unit price'];
    rows = data.products.filter((product) => !product.isDeleted).map((product) => {
      const price = data.prices.filter((item) => item.prodCode === product.prodCode && !item.isDeleted).sort((a, b) => b.effDate.localeCompare(a.effDate))[0];
      return [product.prodCode, product.description, product.unit, price?.unitPrice ?? 0];
    });
  } else if (report?.id === 'topProducts') {
    headers = ['Rank', 'Product code', 'Description', 'Units sold', 'Sales total'];
    rows = data.products.filter((product) => !product.isDeleted).map((product) => {
      const details = data.saleDetails.filter((detail) => detail.prodCode === product.prodCode && !detail.isDeleted && activeSales.some((sale) => sale.transNo === detail.transNo));
      const total = details.reduce((sum, detail) => sum + Number(detail.quantity), 0);
      return [product.prodCode, product.description, total, details.reduce((sum, detail) => {
        const sale = activeSales.find((item) => item.transNo === detail.transNo);
        return sum + (sale ? lineValue(sale, detail) : 0);
      }, 0)];
    }).sort((a, b) => b[3] - a[3]).slice(0, Number(topN) || 10)
      .map((row, index) => [index + 1, ...row]);
  } else if (report?.id === 'activeEmployees' || report?.id === 'allEmployees') {
    headers = ['Employee no.', 'Name', 'Gender', 'Hire date', 'Separation date', 'Status'];
    rows = data.employees.filter((employee) => !employee.isDeleted && (report.id === 'allEmployees' || !employee.sepDate))
      .map((employee) => [employee.empNo, `${employee.firstName} ${employee.lastName}`, employee.gender, employee.hireDate, employee.sepDate || '—', employee.sepDate ? 'Separated' : 'Active']);
  } else if (report?.id === 'empJobHistory') {
    headers = ['Employee', 'Job', 'Department', 'Effective date', 'Salary'];
    rows = data.jobHistory.filter((item) => !item.isDeleted && item.empNo === selectedEmployee)
      .sort((a, b) => b.effDate.localeCompare(a.effDate))
      .map((item) => [`${item.empNo} · ${data.employees.find((employee) => employee.empNo === item.empNo)?.lastName || ''}`, data.jobs.find((job) => job.jobCode === item.jobCode)?.jobDesc || item.jobCode, data.departments.find((department) => department.deptCode === item.deptCode)?.deptName || item.deptCode, item.effDate, item.salary]);
  } else if (report?.id === 'topSales') {
    headers = ['Rank', 'Transaction', 'Date', 'Customer', 'Sales employee', 'Total'];
    rows = activeSales.map((sale) => [sale.transNo, sale.salesDate, customers.find((customer) => customer.custNo === sale.custNo)?.custName || sale.custNo, data.employees.find((employee) => employee.empNo === sale.empNo)?.lastName || sale.empNo, saleValue(sale)])
      .sort((a, b) => b[4] - a[4]).slice(0, Number(topN) || 10).map((row, index) => [index + 1, ...row]);
  }

  useEffect(() => {
    if (!availableReports.some((item) => item.id === reportId)) setReportId(availableReports[0]?.id || '');
  }, [availableReports, reportId]);

  if (!availableReports.length) return <section className="content-panel empty-report">No reports are assigned to your account.</section>;

  return (
    <section className="content-panel reports-panel">
      <div className="module-toolbar"><div><span className="section-kicker">BUSINESS INTELLIGENCE</span><h2>Reports</h2><p>Explore operational performance and export a print-ready report.</p></div>
        <div className="report-actions"><button className="button button-outline" onClick={() => window.print()}>Print / Save PDF</button></div>
      </div>
      <div className="module-tabs report-tabs" role="tablist" aria-label="Available reports">
        {availableReports.map((item) => <button key={item.id} role="tab" aria-selected={report?.id === item.id} className={report?.id === item.id ? 'active' : ''} onClick={() => setReportId(item.id)}>{item.label}</button>)}
      </div>
      {['topCustomers', 'topProducts', 'topSales'].includes(report?.id) && <div className="report-filters">
        <label>From <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
        <label>To <input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
        <label>Top <input type="number" min="1" max="100" value={topN} onChange={(event) => setTopN(event.target.value)} /></label>
      </div>}
      {report?.id === 'empJobHistory' && <div className="report-filters"><label>Employee
        <select value={selectedEmployee} onChange={(event) => setSelectedEmployee(event.target.value)}>
          <option value="">Select an employee</option>
          {data.employees.filter((employee) => !employee.isDeleted).map((employee) => <option key={employee.empNo} value={employee.empNo}>{employee.empNo} — {employee.firstName} {employee.lastName}</option>)}
        </select>
      </label></div>}
      <div className="report-title"><span className="section-kicker">HOPE, INC. ERP</span><h3>{report?.label}</h3><p>Generated {new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(new Date())}</p></div>
      <div className="table-scroll"><table className="data-table"><thead><tr>{headers.map((header) => <th key={header}>{header}</th>)}</tr></thead>
        <tbody>{rows.map((row, index) => <tr key={`${report.id}-${index}`}>{row.map((cell, cellIndex) => <td key={cellIndex}>{typeof cell === 'number' && ['Sales total', 'Latest unit price', 'Total', 'Salary'].includes(headers[cellIndex]) ? `$${cell.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : cell}</td>)}</tr>)}
          {!rows.length && <tr><td className="empty-state" colSpan={headers.length}>{report?.id === 'empJobHistory' && !selectedEmployee ? 'Select an employee to view job history.' : 'No records found for this report.'}</td></tr>}
        </tbody>
      </table></div>
    </section>
  );
}

function AuditLogPage() {
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    async function loadAuditLogs() {
      setLoading(true);
      setError('');

      const { data: rows, error: fetchError } = await supabase
        .from('audit_logs')
        .select('id, table_name, action, record_id, performed_by, old_data, new_data, created_at')
        .order('created_at', { ascending: false })
        .limit(100);

      if (fetchError) {
        setError(fetchError.message);
        setLoading(false);
        return;
      }

      const ids = [...new Set((rows || [])
        .map((row) => row.performed_by)
        .filter(Boolean))];

      let profiles = [];

      if (ids.length) {
        const { data: profileRows } = await supabase
          .from('app_profiles')
          .select('id, first_name, last_name, email')
          .in('id', ids);

        profiles = profileRows || [];
      }

      const profileMap = new Map(profiles.map((profile) => [
        profile.id,
        `${profile.first_name || ''} ${profile.last_name || ''}`.trim() || profile.email
      ]));

      setLogs((rows || []).map((row) => ({
        ...row,
        performer: profileMap.get(row.performed_by) || row.performed_by || 'System'
      })));

      setLoading(false);
    }

    loadAuditLogs();
  }, []);

  return (
    <section className="content-panel">
      <div className="module-toolbar">
        <div>
          <span className="section-kicker">SECURITY</span>
          <h2>Audit log</h2>
          <p>Review recent account activity and changes recorded by the system.</p>
        </div>
          <button className="button button-outline" onClick={() => window.location.reload()}>
            Refresh
          </button>
      </div>

      {error && <Alert message={{ type: 'error', text: error }} />}

      {loading ? (
        <p>Loading audit logs...</p>
      ) : (
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Performed by</th>
                <th>Action</th>
                <th>Table</th>
                <th>Record ID</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((log) => (
                <tr key={log.id}>
                  <td>{new Date(log.created_at).toLocaleString()}</td>
                  <td>{log.performer}</td>
                  <td>{log.action}</td>
                  <td>{log.table_name}</td>
                  <td>{log.record_id || '—'}</td>
                  <td>
                    <details>
                      <summary>View changes</summary>
                      <pre>{JSON.stringify({
                        before: log.old_data,
                        after: log.new_data
                      }, null, 2)}</pre>
                    </details>
                  </td>
                </tr>
              ))}
              {!logs.length && (
                <tr>
                  <td className="empty-state" colSpan="6">
                    No audit records found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
function UserManagement({ user, users, onSave, onDelete, onStatus, onPermissions }) {
  const isSuper = user.role === 'superadmin';
  const [editing, setEditing] = useState(null);
  const [rightsUser, setRightsUser] = useState(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [form, setForm] = useState({ firstName: '', lastName: '', email: '', password: '', role: 'user' });
  const [rights, setRights] = useState([]);
  const visible = users.filter((entry) => (isSuper || entry.role !== 'superadmin') &&
    `${entry.firstName} ${entry.lastName} ${entry.email}`.toLowerCase().includes(search.toLowerCase()));

  function openForm(entry = null) {
    setEditing(entry?.email ?? '');
    setForm(entry ? { ...entry, password: '' } : { firstName: '', lastName: '', email: '', password: '', role: 'user' });
    setError('');
  }

  async function submit(event) {
    event.preventDefault();
    const result = await onSave(form, editing || null);
    if (result.error) setError(result.error);
    else setEditing(null);
  }

  async function removeAccount(entry) {
    if (entry.email.toLowerCase() === user.email.toLowerCase()) {
      setError('You cannot remove your own account.');
      return;
    }
    if (!window.confirm(`Permanently remove ${entry.firstName} ${entry.lastName} (${entry.email}) from Hope, Inc. ERP?`)) return;
    const result = await onDelete(entry.email);
    if (result?.error) setError(result.error);
  }

  function togglePermission(permission) {
    const group = Object.entries(PERMISSION_GROUP_VIEWS).find(([, viewPermission]) => viewPermission === permission)?.[0];
    setRights((current) => {
      if (current.includes(permission)) {
        return current.filter((value) => value !== permission && (!group || !value.startsWith(`${group}.`)));
      }
      return [...current, permission];
    });
  }

  return (
    <>
      <section className="content-panel users-panel">
        <div className="module-toolbar"><div><span className="section-kicker">ACCESS CONTROL</span><h2>User management</h2><p>{isSuper ? 'Manage every account, assign roles, and configure permissions.' : 'Manage User accounts. Superadmin accounts are hidden and protected.'} Accounts and roles are secured in Supabase.</p></div>
          <div className="toolbar-actions"><label className="search-field"><span className="sr-only">Search users</span><span className="search-icon" aria-hidden="true">⌕</span><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search users" /></label><button className="button button-primary" onClick={() => openForm()}>＋ Add user</button></div>
        </div>
        <Alert message={error && editing === null ? { type: 'error', text: error } : null} />
        <div className="table-scroll"><table className="data-table"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>{visible.map((entry) => {
            const manageable = isSuper || entry.role === 'user';
            const self = entry.email.toLowerCase() === user.email.toLowerCase();
            return <tr key={entry.email}>
              <td className="company-cell">{entry.firstName} {entry.lastName}</td><td>{entry.email}</td>
              <td><span className={`role-badge role-${entry.role}`}>{entry.role}</span></td>
              <td><span className={`status-badge ${entry.status === 'active' ? 'status-active' : 'status-inactive'}`}>{entry.status || 'active'}</span></td>
              <td><div className="row-actions">
                {manageable && entry.status === 'pending' && <><button className="table-action" onClick={() => onStatus(entry.email, 'active')}>Approve</button><button className="table-action table-action-danger" onClick={() => onStatus(entry.email, 'disapproved')}>Disapprove</button></>}
                {manageable && entry.status === 'active' && !self && <button className="table-action table-action-danger" onClick={() => onStatus(entry.email, 'blocked')}>Block</button>}
                {manageable && entry.status === 'blocked' && <button className="table-action" onClick={() => onStatus(entry.email, 'active')}>Unblock</button>}
                {manageable && <button className="table-action" onClick={() => openForm(entry)}>Edit</button>}
                {manageable && entry.role === 'user' && <button className="table-action" onClick={() => { setRightsUser(entry); setRights([...(entry.perms || [])]); }}>Rights</button>}
                {manageable && !self && <button className="table-action table-action-danger" onClick={() => removeAccount(entry)}>Delete</button>}
              </div></td>
            </tr>;
          })}
          {!visible.length && <tr><td className="empty-state" colSpan="5">No users match your search.</td></tr>}</tbody>
        </table></div>
      </section>
      {editing !== null && <Modal title={editing ? 'Edit account' : 'Add account'} subtitle={editing ? "Update this user's profile and access level." : 'Create a Supabase Auth account with an active profile.'} onClose={() => setEditing(null)}>
        <form className="modal-body" onSubmit={submit}><Alert message={error ? { type: 'error', text: error } : null} />
          <div className="form-row"><div className="form-group"><label htmlFor="user-first">First name</label><input id="user-first" value={form.firstName} onChange={(event) => setForm({ ...form, firstName: event.target.value })} required /></div>
            <div className="form-group"><label htmlFor="user-last">Last name</label><input id="user-last" value={form.lastName} onChange={(event) => setForm({ ...form, lastName: event.target.value })} required /></div></div>
          <div className="form-group"><label htmlFor="user-email">Email</label><input id="user-email" type="email" value={form.email} readOnly={Boolean(editing)} onChange={(event) => setForm({ ...form, email: event.target.value })} required /></div>
          {!editing && <PasswordField id="user-password" label="Temporary password" minLength="8" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} helpText="At least 8 characters. Share it securely with the new user." />}
          {isSuper && <div className="form-group"><label htmlFor="user-role">Role</label><select id="user-role" value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })}><option value="user">User</option><option value="admin">Admin</option><option value="superadmin">Superadmin</option></select></div>}
          <div className="modal-actions"><button type="button" className="button button-outline" onClick={() => setEditing(null)}>Cancel</button><button className="button button-primary" type="submit">Save account</button></div>
        </form>
      </Modal>}
      {rightsUser && <Modal title={`Permissions · ${rightsUser.firstName}`} subtitle="Choose the modules and actions this user can access." onClose={() => setRightsUser(null)} wide>
        <div className="rights-grid">{['customers', 'products', 'hr', 'sales', 'reports'].map((group) => {
          const permissions = PERMISSIONS.filter((permission) => permission.startsWith(`${group}.`));
          const viewPermission = PERMISSION_GROUP_VIEWS[group];
          return <fieldset key={group}><legend>{group === 'hr' ? 'Human resources' : group[0].toUpperCase() + group.slice(1)}</legend>
            {permissions.map((permission) => <label key={permission}><input type="checkbox" checked={rights.includes(permission)} disabled={permission !== viewPermission && !rights.includes(viewPermission)} onChange={() => togglePermission(permission)} /><span>{permission === viewPermission ? 'View module' : permission.split('.').slice(1).join(' · ').replace(/([A-Z])/g, ' $1')}</span></label>)}
          </fieldset>;
        })}</div>
        <div className="modal-actions rights-actions"><button className="button button-outline" onClick={() => setRightsUser(null)}>Cancel</button><button className="button button-primary" onClick={() => { onPermissions(rightsUser.email, rights); setRightsUser(null); }}>Save permissions</button></div>
      </Modal>}
    </>
  );
}

function Dashboard({ user, users, customers, data, dataError, dataLoading, onReloadData, appError, clearError, onLogout, onCustomerSave, onCustomerState, onRecordSave, onRecordState, onUserSave, onUserDelete, onUserStatus, onUserPermissions, onDeletePreview, onPermanentDelete }) {
  const [activePage, setActivePage] = useState('dashboard');
  useEffect(() => {
  window.scrollTo({ top: 0, behavior: 'instant' });
}, [activePage]);
  const visibleModules = MODULES.filter((module) => {
    if (module.adminOnly) return isAdmin(user);
    return !module.permission || hasPermission(user, module.permission, users);
  });
  const currentPage = visibleModules.find((module) => module.id === activePage) || visibleModules[0];
  const name = `${user.firstName || 'User'} ${user.lastName || ''}`.trim();

  return (
    <div className="dashboard-shell">
      <header className="dashboard-header">
        <Brand compact />
        <nav className="dashboard-nav" aria-label="Main navigation">
          {visibleModules.map((module) => (
  <button
    className={currentPage.id === module.id ? 'nav-item active' : 'nav-item'}
    key={module.id}
    onClick={() => setActivePage(module.id)}
    aria-current={currentPage.id === module.id ? 'page' : undefined}
  >
    <span className="nav-initials">{module.initials}</span>
    {module.label}
  </button>
))}
        </nav>
        <div className="account-area"><div className="account-user"><span className="account-avatar">{name.charAt(0).toUpperCase()}</span><span className="account-copy"><strong>{name}</strong><small>{user.role}</small></span><span className={`role-badge role-${user.role}`}>{user.role}</span></div>
          <button className="button button-ghost logout-button" onClick={onLogout}>Sign out</button></div>
      </header>
      <main className="dashboard-main">
        <div key={currentPage.id} className="page-transition">
          <div className="page-heading"><div><span className="section-kicker">HOPE, INC. ERP / WORKSPACE</span><h1>{currentPage.label}</h1></div><span className="page-date">{new Intl.DateTimeFormat('en', { dateStyle: 'full' }).format(new Date())}</span></div>
          <div className="local-demo-warning" role="note">
            Supabase Auth secures your session. Database RLS grants each active account access only to the modules and actions assigned to it.
            <button className="button button-outline" onClick={onReloadData} disabled={dataLoading}>{dataLoading ? 'Loading…' : 'Refresh ERP data'}</button>
          </div>
          {dataError && <div className="app-notice"><Alert message={{ type: 'error', text: dataError }} /></div>}
          {appError && <div className="app-notice"><Alert message={{ type: 'error', text: appError }} /><button className="icon-button" onClick={clearError} aria-label="Dismiss error">×</button></div>}
          {currentPage.id === 'dashboard' && <Overview user={user} users={users} data={data} onNavigate={setActivePage} />}
          {currentPage.id === 'customers' && <CustomersPage user={user} users={users} customers={customers} onSave={onCustomerSave} onChangeState={onCustomerState} onDeletePreview={onDeletePreview} onPermanentDelete={onPermanentDelete} />}
          {['products', 'hr', 'sales'].includes(currentPage.id) && <RecordsPage key={currentPage.id} section={currentPage.id} user={user} users={users} data={data} customers={customers} onSave={onRecordSave} onChangeState={onRecordState} onDeletePreview={onDeletePreview} onPermanentDelete={onPermanentDelete} />}
          {currentPage.id === 'reports' && <ReportsPage user={user} users={users} data={data} customers={customers} />}
          {currentPage.id === 'users' && <UserManagement user={user} users={users} onSave={onUserSave} onDelete={onUserDelete} onStatus={onUserStatus} onPermissions={onUserPermissions} />}
          {currentPage.id === 'audit' && <AuditLogPage />}
          <footer className="dashboard-footer"><Brand compact /><span>© 2026 Hope, Inc. ERP · All rights reserved.</span></footer>
        </div>
      </main>
    </div>
  );
}

export default function App() {
  const [authUser, setAuthUser] = useState(null);
  const [currentUser, setCurrentUser] = useState(null);
  const [users, setUsers] = useState([]);
  const [authMode, setAuthMode] = useState(null);
  const [appError, setAppError] = useState('');
  const [data, setData] = useState(EMPTY_DATA);
  const [dataError, setDataError] = useState('');
  const [dataLoading, setDataLoading] = useState(false);
  const customers = data.customers;
  const [loading, setLoading] = useState(Boolean(supabaseConfigured));

  async function signOut() {
  if (!supabase) return;

  const { error } = await supabase.auth.signOut();

  if (error) setAppError(`Could not sign out: ${error.message}`);
}

  useEffect(() => {
    let active = true;
    if (!supabaseConfigured || !supabase) {
      setAppError('Supabase is not configured. Add the project URL and publishable key to Client/.env.local, then restart Vite.');
      setLoading(false);
      return undefined;
    }

    const recoveryRedirect = isPasswordRecoveryRedirect();
    const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return;

      setAuthUser(session?.user || null);
      setAppError('');

      if (event === 'PASSWORD_RECOVERY' || (recoveryRedirect && event === 'INITIAL_SESSION' && session)) {
        setAuthMode('reset-password');
      }
    });

    if (recoveryRedirect) setAuthMode('reset-password');

    supabase.auth.getSession().then(({ data: sessionData, error }) => {
      if (!active) return;
      if (error) setAppError(`Could not restore sign-in: ${error.message}`);
      setAuthUser(sessionData.session?.user || null);
      setLoading(false);
    }).catch((error) => {
      if (!active) return;
      setAppError(`Could not connect to Supabase Auth: ${error.message}`);
      setLoading(false);
    });
    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  async function reloadWorkspace() {
    if (!authUser || !supabase) return;
    setDataLoading(true);
    setDataError('');
    try {
      const workspace = await loadWorkspace(authUser.id);
      setCurrentUser(workspace.user);
      setUsers(workspace.users);
      setData(workspace.data);
      if (workspace.user.status !== 'active') {
        setData(EMPTY_DATA);
        setDataError(workspace.user.status === 'blocked'
          ? 'This account is blocked. Contact an administrator.'
          : workspace.user.status === 'disapproved'
            ? 'This account request was not approved.'
            : 'Your email is confirmed. An administrator must approve your account before you can enter.');
      }
    } catch (error) {
      if (!currentUser) {
        setCurrentUser(null);
        setUsers([]);
        setData(EMPTY_DATA);
      }
      setDataError(error.message || 'Could not load your Hope workspace.');
    } finally {
      setDataLoading(false);
    }
  }

  useEffect(() => {
    if (!authUser) {
      setCurrentUser(null);
      setUsers([]);
      setData(EMPTY_DATA);
      setDataError('');
      setDataLoading(false);
      setLoading(false);
      return;
    }
    reloadWorkspace();
  }, [authUser]);

  async function saveRecord(collection, record, keyFields, editKey = null) {
    const permission = WRITE_PERMISSIONS[collection]?.[editKey ? 'edit' : 'add'];
    if (!permission || !hasPermission(currentUser, permission, users)) {
      return { error: 'Your account does not have permission to make this change.' };
    }
    const cleaned = Object.fromEntries(Object.entries(record).filter(([key]) => !['isDeleted', 'stamp'].includes(key)));
    let query = supabase.from(ERP_TABLES[collection].name);
    if (editKey) {
      query = query.update(toDatabaseRow(cleaned, collection));
      editKey.split('|').forEach((value, index) => {
        const key = keyFields[index];
        const databaseKey = Object.entries(DATABASE_FIELD_NAMES).find(([, field]) => field === key)?.[0] || key;
        query = query.eq(databaseKey, value);
      });
    } else {
      query = query.insert(toDatabaseRow(cleaned, collection));
    }
    const { data: saved, error } = await query.select('*').maybeSingle();
    if (error) return { error: error.message };
    if (!saved) return { error: 'No record was changed. Check the record key and your admin role.' };
    try { await reloadWorkspace(); } catch (error) {
      return { error: `The change was saved, but the workspace could not refresh: ${error.message}` };
    }
    return {};
  }

  async function saveCustomer(form, editNo) {
    const record = {
      ...(editNo ? { custNo: form.custNo.trim() } : {}),
      custName: form.custName.trim(),
      address: form.address.trim(),
      payterms: form.payterms.trim(),
    };
    const invalidFields = [
      ['Company name', record.custName],
      ['Address', record.address],
      ['Payment terms', record.payterms],
    ].filter(([, value]) => !value);
    if (invalidFields.length) {
      return { error: `Complete these required fields: ${invalidFields.map(([label]) => label).join(', ')}.` };
    }
    const result = await saveRecord('customers', record, ['custNo'], editNo || null);
    if (result.error?.includes('"pay_ck"')) {
      return { error: 'Payment terms must match a value allowed by the database. Check an existing customer or the customer.pay_ck constraint.' };
    }
    return result;
  }

  async function saveModuleRecord(collection, form, editKey) {
    const config = COLLECTIONS[collection];
    const formFields = config.fields.filter((field) => !(field.generated && !editKey));
    const record = Object.fromEntries(formFields.map((field) => [
      field.key,
      field.type === 'number' ? Number(form[field.key]) : String(form[field.key] ?? '').trim(),
    ]));
    const invalidFields = formFields.filter((field) => !field.optional && (
      record[field.key] === '' || record[field.key] === null
      || (field.type === 'number' && (!Number.isFinite(record[field.key]) || record[field.key] <= 0))
    ));
    if (invalidFields.length) {
      return { error: `Complete these required fields with valid values: ${invalidFields.map((field) => field.label).join(', ')}.` };
    }
    if (collection === 'employees' && record.birthDate > record.hireDate) {
      return { error: 'Hire date cannot be earlier than birth date.' };
    }
    if (collection === 'employees' && record.sepDate && record.sepDate < record.hireDate) {
      return { error: 'Separation date cannot be earlier than hire date.' };
    }
    return saveRecord(collection, record, config.key, editKey);
  }

  async function changeRecordState(collection, key, isDeleted) {
    const permission = WRITE_PERMISSIONS[collection]?.delete;
    if (!permission || !hasPermission(currentUser, permission, users)) {
      return setAppError('Your account does not have permission to change this record status.');
    }
    const config = collection === 'customers' ? { key: ['custNo'] } : COLLECTIONS[collection];
    let query = supabase.from(ERP_TABLES[collection].name).update({ is_deleted: isDeleted });
    key.split('|').forEach((value, index) => {
      const field = config.key[index];
      const databaseKey = Object.entries(DATABASE_FIELD_NAMES).find(([, appField]) => appField === field)?.[0] || field;
      query = query.eq(databaseKey, value);
    });
    const { error } = await query;
    if (error) return setAppError(`Could not update record: ${error.message}`);
    await reloadWorkspace();
  }

  async function invokePermanentDelete(body) {
    const { data: result, error } = await supabase.functions.invoke('permanently-delete', { body });
    if (!error) {
      return result && typeof result === 'object'
        ? result
        : { error: 'The permanent-delete service returned an empty response.' };
    }
    if (error.context && typeof error.context.json === 'function') {
      const response = await error.context.json().catch(() => null);
      if (response && typeof response.error === 'string') return { error: response.error };
    }
    return { error: error.message };
  }

  async function previewPermanentDelete(table, key) {
    return invokePermanentDelete({ action: 'preview', table, key });
  }

  async function permanentlyDelete(table, key, selectedIds) {
    const result = await invokePermanentDelete({ action: 'delete', table, key, selectedIds });
    if (result.error) return result;
    await reloadWorkspace();
    return {};
  }

  async function saveUser(form, editEmail) {
  if (!isAdmin(currentUser)) {
    return { error: 'Only administrators can manage accounts.' };
  }

  if (!editEmail) {
    const email = form.email.trim().toLowerCase();

    if (!email || !form.firstName.trim() || !form.lastName.trim() || form.password.length < 8) {
      return { error: 'Enter the account name, a valid email, and a password of at least 8 characters.' };
    }

    const { error } = await supabase.functions.invoke('manage-user', {
      body: {
        action: 'create',
        email,
        password: form.password,
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        role: form.role,
      },
    });

    if (error) return { error: error.message };

    try {
      await reloadWorkspace();
    } catch (error) {
      return { error: error.message };
    }

    return {};
  }

  const target = users.find(
    (entry) => entry.email.toLowerCase() === editEmail.toLowerCase()
  );

  if (!target) {
    return { error: 'This account no longer exists. Refresh and try again.' };
  }

  if (currentUser.role !== 'superadmin' && target.role !== 'user') {
    return { error: 'Admins can only manage User accounts.' };
  }

  const { error } = await supabase.functions.invoke('manage-user', {
    body: {
      action: 'update',
      userId: target.id,
      firstName: form.firstName.trim(),
      lastName: form.lastName.trim(),
      role: form.role,
    },
  });

  if (error) return { error: error.message };

  try {
    await reloadWorkspace();
  } catch (error) {
    return { error: error.message };
  }

  return {};
}
  async function deleteUser(email) {
    const target = users.find((entry) => entry.email.toLowerCase() === email.toLowerCase());
    if (!target) return { error: 'This account no longer exists.' };
    const { error } = await supabase.functions.invoke('manage-user', { body: { action: 'delete', userId: target.id } });
    if (error) return { error: error.message };
    try { await reloadWorkspace(); } catch (error) { return { error: error.message }; }
    return {};
  }

  async function changeUserStatus(email, status) {
  const target = users.find(
    (entry) => entry.email.toLowerCase() === email.toLowerCase()
  );

  if (
    !target ||
    !isAdmin(currentUser) ||
    (currentUser.role !== 'superadmin' && target.role !== 'user')
  ) {
    return setAppError('You are not allowed to change this account status.');
  }

  if (email.toLowerCase() === currentUser.email.toLowerCase()) {
    return setAppError('You cannot change your own account status.');
  }

  const { error } = await supabase.functions.invoke('manage-user', {
    body: {
      action: 'status',
      userId: target.id,
      status,
    },
  });

  if (error) {
  let message = error.message;

  try {
    const response = await error.context.json();
    message = response.error || message;
  } catch {}

  return setAppError(`Could not update account status: ${message}`);
}

  try {
    await reloadWorkspace();
  } catch (error) {
    setAppError(error.message);
  }
}

  async function changeUserPermissions(email, perms) {
    const target = users.find((entry) => entry.email.toLowerCase() === email.toLowerCase());
    if (!target || !isAdmin(currentUser) || target.role !== 'user') {
      return setAppError('Only administrators can change permissions for User accounts.');
    }
    const { error } = await supabase.from('app_profiles').update({ permissions: perms }).eq('id', target.id);
    if (error) return setAppError(`Could not update user permissions: ${error.message}`);
    try { await reloadWorkspace(); } catch (error) { setAppError(error.message); }
  }

  return (
  <>
    {authMode === 'reset-password' ? (
  <ResetPasswordModal
    onUpdatePassword={updatePassword}
    onClose={() => {
      setAuthMode(null);
      signOut();
    }}
  />
) : currentUser?.status === 'active' && data ? (
      <Dashboard
        user={currentUser}
        users={users}
        customers={customers}
        data={data}
        dataError={dataError}
        dataLoading={dataLoading}
        onReloadData={reloadWorkspace}
        appError={appError}
        clearError={() => setAppError('')}
        onLogout={signOut}
        onCustomerSave={saveCustomer}
        onCustomerState={(custNo, isDeleted) => changeRecordState('customers', custNo, isDeleted)}
        onRecordSave={saveModuleRecord}
        onRecordState={changeRecordState}
        onUserSave={saveUser}
        onUserDelete={deleteUser}
        onUserStatus={changeUserStatus}
        onUserPermissions={changeUserPermissions}
        onDeletePreview={previewPermanentDelete}
        onPermanentDelete={permanentlyDelete}
      />
    ) : loading || (authUser && !currentUser && !dataError) ? (
      <div className="storage-warning" role="status">
        Connecting to your Hope database...
      </div>
    ) : (
      <>
        <LandingPage openAuth={setAuthMode} />

        {authMode === 'register' && supabaseConfigured && (
          <RegisterModal
            onClose={() => setAuthMode(null)}
            onRegister={register}
          />
        )}

        {authMode === 'login' && supabaseConfigured && (
          <LoginModal
            onClose={() => setAuthMode(null)}
            onSignIn={signIn}
             onRequestReset={requestPasswordReset}
          />
        )}

        {(appError || dataError) && (
          <div className="connection-error" role="alert">
            <Alert message={{ type: 'error', text: appError || dataError }} />
            {authUser && (
              <button className="button button-outline" onClick={signOut}>
                Sign out
              </button>
            )}
          </div>
        )}
      </>
    )}
  </>
);
}
