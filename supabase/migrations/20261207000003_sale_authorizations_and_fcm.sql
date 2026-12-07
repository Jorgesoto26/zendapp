-- ============================================================================
-- NOTIFICACIONES PUSH (FCM) Y AUTORIZACIÓN EN LÍNEA DE VENTAS QUE EXCEDEN TOPE
-- Archivo: 20261207000003_sale_authorizations_and_fcm.sql
-- ============================================================================

-- 1. Columna fcm_token en profiles
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS fcm_token text;

-- 2. Tabla de solicitudes de autorización de venta
CREATE TABLE IF NOT EXISTS public.sale_authorization_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacion_id uuid REFERENCES public.organizaciones(id) ON DELETE CASCADE,
  vendedor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  admin_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  tipo_operacion text NOT NULL DEFAULT 'venta',
  documento text DEFAULT '',
  cliente_nombre text DEFAULT '',
  descripcion text DEFAULT '',
  monto numeric NOT NULL,
  interes numeric NOT NULL DEFAULT 0,
  num_cuotas integer NOT NULL DEFAULT 30,
  currency_code text NOT NULL DEFAULT 'COP',
  estado text NOT NULL DEFAULT 'pendiente',
  motivo_rechazo text,
  responded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.sale_authorization_requests
  ADD COLUMN IF NOT EXISTS tipo_operacion text NOT NULL DEFAULT 'venta',
  ADD COLUMN IF NOT EXISTS descripcion text DEFAULT '';

ALTER TABLE public.sale_authorization_requests
  ALTER COLUMN documento DROP NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sale_auth_req_admin_estado
  ON public.sale_authorization_requests (admin_id, estado, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sale_auth_req_vendedor
  ON public.sale_authorization_requests (vendedor_id, created_at DESC);

ALTER TABLE public.sale_authorization_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "sale_auth_select_own_or_admin" ON public.sale_authorization_requests;
CREATE POLICY "sale_auth_select_own_or_admin" ON public.sale_authorization_requests
  FOR SELECT TO authenticated
  USING (
    vendedor_id = auth.uid()
    OR admin_id = auth.uid()
    OR public.is_same_hierarchy(vendedor_id)
  );

DROP POLICY IF EXISTS "sale_auth_insert_vendedor" ON public.sale_authorization_requests;
CREATE POLICY "sale_auth_insert_vendedor" ON public.sale_authorization_requests
  FOR INSERT TO authenticated
  WITH CHECK (vendedor_id = auth.uid());

DROP POLICY IF EXISTS "sale_auth_update_admin" ON public.sale_authorization_requests;
CREATE POLICY "sale_auth_update_admin" ON public.sale_authorization_requests
  FOR UPDATE TO authenticated
  USING (
    admin_id = auth.uid()
    OR public.is_same_hierarchy(vendedor_id)
  );

-- Habilitar Realtime para respuesta instantánea al vendedor y al admin
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'sale_authorization_requests'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.sale_authorization_requests;
  END IF;
END $$;


-- 3. Guardar token FCM del usuario autenticado
CREATE OR REPLACE FUNCTION public.save_user_fcm_token(p_token text)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_clean_token text := NULLIF(trim(COALESCE(p_token, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'No autenticado');
  END IF;

  -- Un dispositivo físico (token) solo puede estar asociado a una cuenta activa a la vez
  IF v_clean_token IS NOT NULL THEN
    UPDATE public.profiles
    SET fcm_token = NULL,
        updated_at = now()
    WHERE fcm_token = v_clean_token
      AND id <> auth.uid();
  END IF;

  UPDATE public.profiles
  SET fcm_token = v_clean_token,
      updated_at = now()
  WHERE id = auth.uid();

  RETURN json_build_object('success', true);
END;
$$;

GRANT EXECUTE ON FUNCTION public.save_user_fcm_token(text) TO authenticated, service_role;


-- 4. Crear solicitud de autorización de venta o gasto
DROP FUNCTION IF EXISTS public.create_sale_auth_request(text, text, numeric, numeric, integer, text);
CREATE OR REPLACE FUNCTION public.create_sale_auth_request(
  p_documento text DEFAULT '',
  p_cliente_nombre text DEFAULT '',
  p_monto numeric DEFAULT 0,
  p_interes numeric DEFAULT 0,
  p_num_cuotas integer DEFAULT 30,
  p_currency_code text DEFAULT 'COP',
  p_tipo_operacion text DEFAULT 'venta',
  p_descripcion text DEFAULT ''
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id          uuid := auth.uid();
  v_vendedor         RECORD;
  v_admin_id         uuid;
  v_admin_fcm        text;
  v_vendedor_nombre  text;
  v_req              RECORD;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'No autenticado');
  END IF;

  SELECT * INTO v_vendedor FROM public.profiles WHERE id = v_user_id;
  IF v_vendedor.id IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Perfil no encontrado');
  END IF;

  v_admin_id := v_vendedor.superior_id;
  IF v_admin_id IS NULL AND v_vendedor.organizacion_id IS NOT NULL THEN
    SELECT admin_id INTO v_admin_id
    FROM public.organizaciones
    WHERE id = v_vendedor.organizacion_id;
  END IF;

  IF v_admin_id IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'No se encontró un administrador asignado');
  END IF;

  SELECT fcm_token INTO v_admin_fcm
  FROM public.profiles
  WHERE id = v_admin_id;

  v_vendedor_nombre := COALESCE(
    NULLIF(TRIM(COALESCE(v_vendedor.nombre, '') || ' ' || COALESCE(v_vendedor.apellido, '')), ''),
    'Vendedor'
  );

  INSERT INTO public.sale_authorization_requests (
    organizacion_id,
    vendedor_id,
    admin_id,
    tipo_operacion,
    documento,
    cliente_nombre,
    descripcion,
    monto,
    interes,
    num_cuotas,
    currency_code,
    estado
  ) VALUES (
    v_vendedor.organizacion_id,
    v_user_id,
    v_admin_id,
    COALESCE(NULLIF(trim(p_tipo_operacion), ''), 'venta'),
    COALESCE(trim(p_documento), ''),
    COALESCE(trim(p_cliente_nombre), ''),
    COALESCE(trim(p_descripcion), ''),
    p_monto,
    COALESCE(p_interes, 0),
    COALESCE(p_num_cuotas, 30),
    COALESCE(p_currency_code, 'COP'),
    'pendiente'
  )
  RETURNING * INTO v_req;

  RETURN json_build_object(
    'success', true,
    'request', row_to_json(v_req),
    'vendedor_nombre', v_vendedor_nombre,
    'admin_fcm_token', v_admin_fcm
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_sale_auth_request(text, text, numeric, numeric, integer, text, text, text) TO authenticated, service_role;


-- 5. Responder (Autorizar / Denegar) solicitud desde el Administrador
CREATE OR REPLACE FUNCTION public.respond_sale_auth_request(
  p_request_id uuid,
  p_aprobado boolean,
  p_motivo text DEFAULT NULL
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id          uuid := auth.uid();
  v_req              RECORD;
  v_vendedor_fcm     text;
  v_nuevo_estado     text;
BEGIN
  IF v_user_id IS NULL OR NOT public.is_admin() THEN
    RETURN json_build_object('success', false, 'error', 'Solo administradores pueden responder solicitudes');
  END IF;

  SELECT * INTO v_req
  FROM public.sale_authorization_requests
  WHERE id = p_request_id;

  IF v_req.id IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Solicitud no encontrada');
  END IF;

  IF v_req.admin_id <> v_user_id AND NOT public.is_same_hierarchy(v_req.vendedor_id) THEN
    RETURN json_build_object('success', false, 'error', 'No tienes permiso sobre esta solicitud');
  END IF;

  v_nuevo_estado := CASE WHEN p_aprobado THEN 'aprobada' ELSE 'rechazada' END;

  UPDATE public.sale_authorization_requests
  SET
    estado = v_nuevo_estado,
    motivo_rechazo = CASE WHEN p_aprobado THEN NULL ELSE NULLIF(trim(COALESCE(p_motivo, '')), '') END,
    responded_at = now(),
    updated_at = now()
  WHERE id = p_request_id
  RETURNING * INTO v_req;

  SELECT fcm_token INTO v_vendedor_fcm
  FROM public.profiles
  WHERE id = v_req.vendedor_id;

  RETURN json_build_object(
    'success', true,
    'request', row_to_json(v_req),
    'vendedor_fcm_token', v_vendedor_fcm
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.respond_sale_auth_request(uuid, boolean, text) TO authenticated, service_role;


-- 6. Listar solicitudes pendientes para el Administrador
DROP FUNCTION IF EXISTS public.get_pending_sale_auth_requests();
CREATE OR REPLACE FUNCTION public.get_pending_sale_auth_requests()
RETURNS TABLE (
  id uuid,
  vendedor_id uuid,
  vendedor_nombre text,
  tipo_operacion text,
  documento text,
  cliente_nombre text,
  descripcion text,
  monto numeric,
  interes numeric,
  num_cuotas integer,
  currency_code text,
  estado text,
  created_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT
    r.id,
    r.vendedor_id,
    COALESCE(NULLIF(TRIM(COALESCE(p.nombre, '') || ' ' || COALESCE(p.apellido, '')), ''), 'Vendedor') AS vendedor_nombre,
    COALESCE(r.tipo_operacion, 'venta') AS tipo_operacion,
    r.documento,
    r.cliente_nombre,
    COALESCE(r.descripcion, '') AS descripcion,
    r.monto,
    r.interes,
    r.num_cuotas,
    r.currency_code,
    r.estado,
    r.created_at
  FROM public.sale_authorization_requests r
  JOIN public.profiles p ON p.id = r.vendedor_id
  WHERE r.estado = 'pendiente'
    AND (r.admin_id = auth.uid() OR public.is_same_hierarchy(r.vendedor_id))
  ORDER BY r.created_at DESC;
$$;

GRANT EXECUTE ON FUNCTION public.get_pending_sale_auth_requests() TO authenticated, service_role;
