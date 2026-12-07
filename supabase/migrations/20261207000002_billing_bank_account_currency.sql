-- ============================================================================
-- DIVISA / MONEDA EN CUENTAS BANCARIAS DE RECAUDO
-- Archivo: 20261207000002_billing_bank_account_currency.sql
-- ============================================================================

ALTER TABLE public.billing_bank_accounts
  ADD COLUMN IF NOT EXISTS moneda text NOT NULL DEFAULT 'COP';

COMMENT ON COLUMN public.billing_bank_accounts.moneda IS
  'Código ISO de la divisa de la cuenta bancaria (ej: COP, BRL, USD, MXN)';
