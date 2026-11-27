-- =====================================================================
-- Migración: Permitir PIN / contraseña de 5 dígitos en admin_update_user
-- Fecha: 2026-11-27
-- Descripción:
--   Actualiza la validación de longitud mínima en admin_update_user de 6 a 5
--   caracteres para soportar el acceso ágil con PIN numérico de 5 dígitos.
-- =====================================================================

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

  -- Si se actualiza el país, la moneda y el locale se recalculan automáticamente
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

  -- Si se proporcionó PIN/password (mínimo 5 caracteres), actualizar en auth.users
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

-- Función auxiliar exclusiva para Edge Functions (service_role) que permite
-- establecer contraseñas/PIN de 5 dígitos directamente en auth.users sin la
-- restricción mínima de 6 caracteres de la API pública de GoTrue.
CREATE OR REPLACE FUNCTION public.service_set_user_password(
  p_user_id uuid,
  p_password text
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  IF p_user_id IS NULL OR p_password IS NULL OR length(trim(p_password)) < 5 THEN
    RAISE EXCEPTION 'INVALID_PASSWORD: La contraseña/PIN debe tener al menos 5 caracteres';
  END IF;

  UPDATE auth.users
  SET
    encrypted_password = crypt(trim(p_password), gen_salt('bf', 10)),
    updated_at = now()
  WHERE id = p_user_id;

  RETURN json_build_object('success', true, 'user_id', p_user_id);
END;
$$;

REVOKE ALL ON FUNCTION public.service_set_user_password(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.service_set_user_password(uuid, text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_set_user_password(uuid, text) TO service_role;
