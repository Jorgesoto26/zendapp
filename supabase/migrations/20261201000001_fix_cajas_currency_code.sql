-- ============================================================================
-- CORRECCIÓN DE MONEDA EN CAJAS (HERENCIA AUTOMÁTICA DESDE PROFILES)
-- Archivo: 20261201000001_fix_cajas_currency_code.sql
-- Descripción:
--   1. Corrige cajas existentes cuyo currency_code quedó en 'COP' por defecto
--      cuando el perfil del usuario opera en otra moneda (ej. BRL, MXN, PEN).
--   2. Agrega un trigger BEFORE INSERT en public.cajas para garantizar que toda
--      caja nueva (manual, masiva o automática) herede siempre el currency_code
--      del perfil del usuario.
-- ============================================================================

-- 1. Corregir cajas existentes que tengan moneda desfasada respecto al perfil del usuario
UPDATE public.cajas c
SET currency_code = p.currency_code
FROM public.profiles p
WHERE c.usuario_id = p.id
  AND p.currency_code IS NOT NULL
  AND p.currency_code <> ''
  AND COALESCE(c.currency_code, 'COP') <> p.currency_code;

-- 2. Trigger para heredar siempre la moneda del perfil al insertar una nueva caja
CREATE OR REPLACE FUNCTION public.trg_cajas_sync_currency_from_profile()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_profile_currency text;
BEGIN
  IF NEW.usuario_id IS NOT NULL THEN
    SELECT currency_code INTO v_profile_currency
    FROM public.profiles
    WHERE id = NEW.usuario_id;

    IF v_profile_currency IS NOT NULL AND v_profile_currency <> '' THEN
      NEW.currency_code := v_profile_currency;
    END IF;
  END IF;

  NEW.currency_code := COALESCE(NULLIF(NEW.currency_code, ''), 'COP');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_cajas_inherit_currency ON public.cajas;
CREATE TRIGGER trg_cajas_inherit_currency
  BEFORE INSERT ON public.cajas
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_cajas_sync_currency_from_profile();
