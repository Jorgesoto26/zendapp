-- ============================================================================
-- SOPORTE DE PIN DE 5 DÍGITOS EN admin_update_user Y VALIDACIÓN DE CORREO
-- Archivo: 20261207000002_admin_update_user_pin_5_digits.sql
-- ============================================================================

-- 1. Permitir actualizar PIN/contraseña de 5+ caracteres en admin_update_user
CREATE OR REPLACE FUNCTION public.admin_update_user(
  p_user_id uuid,
  p_nombre text DEFAULT NULL,
  p_apellido text DEFAULT NULL,
  p_dinero_max_caja numeric DEFAULT NULL,
  p_dinero_max_venta numeric DEFAULT NULL,
  p_dinero_max_gasto numeric DEFAULT NULL,
  p_max_cuotas integer DEFAULT NULL,
  p_permite_borrar_venta boolean DEFAULT NULL,
  p_permite_modificar_pagos boolean DEFAULT NULL,
  p_password text DEFAULT NULL,
  p_country_id text DEFAULT NULL,
  p_administrative_division_id text DEFAULT NULL,
  p_city_id text DEFAULT NULL,
  p_timezone text DEFAULT NULL
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_country_rec RECORD;
  v_city_rec RECORD;
  v_currency_code text;
  v_locale text;
  v_timezone text;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'UNAUTHORIZED: solo administradores pueden actualizar usuarios';
  END IF;

  IF p_country_id IS NOT NULL THEN
    SELECT * INTO v_country_rec FROM public.countries WHERE id = p_country_id;
    IF v_country_rec.id IS NOT NULL THEN
      v_currency_code := v_country_rec.currency_code;
      v_locale := v_country_rec.locale;
      v_timezone := v_country_rec.timezone_default;
    END IF;
  END IF;

  IF p_city_id IS NOT NULL THEN
    SELECT * INTO v_city_rec FROM public.cities WHERE id = p_city_id;
    IF v_city_rec.timezone IS NOT NULL AND v_city_rec.timezone <> '' THEN
      v_timezone := v_city_rec.timezone;
    END IF;
  END IF;

  IF p_timezone IS NOT NULL THEN
    v_timezone := p_timezone;
  END IF;

  UPDATE public.profiles
  SET
    nombre = COALESCE(p_nombre, nombre),
    apellido = COALESCE(p_apellido, apellido),
    dinero_max_caja = COALESCE(p_dinero_max_caja, dinero_max_caja),
    dinero_max_venta = COALESCE(p_dinero_max_venta, dinero_max_venta),
    dinero_max_gasto = COALESCE(p_dinero_max_gasto, dinero_max_gasto),
    max_cuotas = COALESCE(p_max_cuotas, max_cuotas),
    permite_borrar_venta = COALESCE(p_permite_borrar_venta, permite_borrar_venta),
    permite_modificar_pagos = COALESCE(p_permite_modificar_pagos, permite_modificar_pagos),
    country_id = COALESCE(p_country_id, country_id),
    administrative_division_id = COALESCE(p_administrative_division_id, administrative_division_id),
    city_id = COALESCE(p_city_id, city_id),
    currency_code = COALESCE(v_currency_code, currency_code),
    locale = COALESCE(v_locale, locale),
    timezone = COALESCE(v_timezone, timezone),
    updated_at = now(),
    update_at = now()
  WHERE id = p_user_id;

  -- Aceptar PIN de 5 dígitos (>= 5 caracteres) al actualizar en auth.users
  IF p_password IS NOT NULL AND length(trim(p_password)) >= 5 THEN
    UPDATE auth.users
    SET
      encrypted_password = crypt(trim(p_password), gen_salt('bf', 10)),
      updated_at = now()
    WHERE id = p_user_id;
  END IF;

  RETURN json_build_object('success', true, 'user_id', p_user_id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_update_user(uuid, text, text, numeric, numeric, numeric, integer, boolean, boolean, text, text, text, text, text) TO authenticated, service_role;


-- 2. RPC dedicada para generar/restablecer el PIN de un usuario subordinado
CREATE OR REPLACE FUNCTION public.admin_reset_user_pin(
  p_user_id uuid,
  p_new_pin text
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
AS $$
DECLARE
  v_clean_pin text := trim(COALESCE(p_new_pin, ''));
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'UNAUTHORIZED: solo administradores pueden restablecer el PIN';
  END IF;

  IF NOT public.is_same_hierarchy(p_user_id) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: usuario no pertenece a tu jerarquía';
  END IF;

  IF length(v_clean_pin) < 5 THEN
    RAISE EXCEPTION 'INVALID_PIN: el PIN debe tener al menos 5 dígitos';
  END IF;

  UPDATE auth.users
  SET
    encrypted_password = crypt(v_clean_pin, gen_salt('bf', 10)),
    updated_at = now()
  WHERE id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'USER_NOT_FOUND: usuario no encontrado';
  END IF;

  RETURN json_build_object('success', true, 'user_id', p_user_id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_reset_user_pin(uuid, text) TO authenticated, service_role;


-- 3. RPC para validar si un correo/usuario ya existe en la organización o en auth.users
CREATE OR REPLACE FUNCTION public.admin_check_email_available(p_email text)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_clean_email text := lower(trim(COALESCE(p_email, '')));
  v_exists      boolean := false;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'UNAUTHORIZED';
  END IF;

  IF v_clean_email = '' THEN
    RETURN json_build_object('available', false, 'reason', 'Correo/usuario vacío');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM auth.users
    WHERE lower(trim(email)) = v_clean_email
  ) INTO v_exists;

  RETURN json_build_object('available', NOT v_exists);
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_check_email_available(text) TO authenticated, service_role;
