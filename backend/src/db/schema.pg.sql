-- =========================================================
-- CipherCube — esquema PostgreSQL (producción)
-- Espejo de schema.sql con tipos nativos de PostgreSQL:
--   · marcas de tiempo  -> TIMESTAMPTZ
--   · montos            -> DOUBLE PRECISION
--   · banderas booleanas-> INTEGER 0/1 (paridad con SQLite y el binding)
-- =========================================================

-- ---- Usuarios ----
CREATE TABLE IF NOT EXISTS users (
  id               TEXT PRIMARY KEY,
  email            TEXT NOT NULL UNIQUE,
  email_normalized TEXT NOT NULL UNIQUE,
  password_hash    TEXT NOT NULL,
  display_name     TEXT,
  plan             TEXT NOT NULL DEFAULT 'free',
  plan_expires_at  TIMESTAMPTZ,
  email_verified   INTEGER NOT NULL DEFAULT 0,
  is_admin         INTEGER NOT NULL DEFAULT 0,
  totp_secret      TEXT,
  totp_enabled     INTEGER NOT NULL DEFAULT 0,
  last_login_at    TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ---- Códigos de recuperación de 2FA (hasheados, de un solo uso) ----
CREATE TABLE IF NOT EXISTS totp_recovery_codes (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_recovery_user ON totp_recovery_codes(user_id);

-- ---- Tokens de verificación de correo (hasheados, de un solo uso) ----
CREATE TABLE IF NOT EXISTS email_verification_tokens (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_emailverify_token ON email_verification_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_emailverify_user ON email_verification_tokens(user_id);

-- ---- Sesiones de refresh ----
CREATE TABLE IF NOT EXISTS refresh_sessions (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL,
  user_agent  TEXT,
  ip          TEXT,
  expires_at  TIMESTAMPTZ NOT NULL,
  revoked_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_refresh_user ON refresh_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_refresh_token ON refresh_sessions(token_hash);

-- ---- Catálogo de planes ----
CREATE TABLE IF NOT EXISTS plans (
  key         TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT,
  features    TEXT NOT NULL DEFAULT '[]',
  active      INTEGER NOT NULL DEFAULT 1,
  sort_order  INTEGER NOT NULL DEFAULT 0
);

-- ---- Pagos / órdenes ----
CREATE TABLE IF NOT EXISTS payments (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider     TEXT NOT NULL,
  provider_ref TEXT NOT NULL,
  plan_key     TEXT NOT NULL REFERENCES plans(key),
  amount       DOUBLE PRECISION,
  currency     TEXT,
  status       TEXT NOT NULL DEFAULT 'pending',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (provider, provider_ref)
);
CREATE INDEX IF NOT EXISTS idx_payments_user ON payments(user_id);

-- ---- Eventos de webhook (idempotencia) ----
CREATE TABLE IF NOT EXISTS webhook_events (
  id          TEXT PRIMARY KEY,
  provider    TEXT NOT NULL,
  event_id    TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (provider, event_id)
);

-- ---- Intentos de compra (clics en "comprar" / inicios de checkout) ----
CREATE TABLE IF NOT EXISTS checkout_attempts (
  id         TEXT PRIMARY KEY,
  user_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
  user_email TEXT,
  plan_key   TEXT NOT NULL,
  provider   TEXT NOT NULL,
  currency   TEXT,
  outcome    TEXT NOT NULL DEFAULT 'started', -- started | completed | abandoned
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_attempts_user ON checkout_attempts(user_id);
CREATE INDEX IF NOT EXISTS idx_attempts_created ON checkout_attempts(created_at);

-- ---- Auditoría / logs de eventos del sistema ----
CREATE TABLE IF NOT EXISTS audit_logs (
  id         TEXT PRIMARY KEY,
  type       TEXT NOT NULL,
  severity   TEXT NOT NULL DEFAULT 'info',
  message    TEXT NOT NULL,
  user_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
  user_email TEXT,
  ip         TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_audit_type ON audit_logs(type);
CREATE INDEX IF NOT EXISTS idx_audit_severity ON audit_logs(severity);

-- =========================================================
-- TIENDA (kit físico). Importes en centavos enteros.
-- =========================================================
CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS products (
  sku         TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents > 0),
  stock       INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS coupons (
  code       TEXT PRIMARY KEY,
  percent    INTEGER NOT NULL CHECK (percent BETWEEN 1 AND 90),
  active     INTEGER NOT NULL DEFAULT 1,
  max_uses   INTEGER,
  used       INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- status: pending | paid | review | preparing | shipped | delivered | cancelled | refunded
-- review = el dinero llegó pero algo no cuadra (importe o inventario): lo decide una persona.
CREATE TABLE IF NOT EXISTS orders (
  id             TEXT PRIMARY KEY,
  code           TEXT NOT NULL UNIQUE,
  key_hash       TEXT NOT NULL,
  user_id        TEXT REFERENCES users(id) ON DELETE SET NULL,
  email          TEXT NOT NULL,
  sku            TEXT NOT NULL REFERENCES products(sku),
  qty            INTEGER NOT NULL CHECK (qty > 0),
  unit_cents     INTEGER NOT NULL,
  discount_cents INTEGER NOT NULL DEFAULT 0,
  shipping_cents INTEGER NOT NULL DEFAULT 0,
  total_cents    INTEGER NOT NULL CHECK (total_cents > 0),
  currency       TEXT NOT NULL DEFAULT 'MXN',
  coupon         TEXT,
  shipping       TEXT NOT NULL,
  provider       TEXT NOT NULL,
  provider_order TEXT,
  payment_ref    TEXT,
  status         TEXT NOT NULL DEFAULT 'pending',
  note           TEXT,
  carrier        TEXT,
  tracking       TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  paid_at        TIMESTAMPTZ,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_email ON orders(email);
CREATE INDEX IF NOT EXISTS idx_orders_provider ON orders(provider, provider_order);
