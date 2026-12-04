-- Bloqueo organizacional de clientes con cartera castigada + gestión de lista de castigados para el Admin

-- 1. RPC para quitar el castigo de una factura (solo admin)
CREATE OR REPLACE FUNCTION public.admin_quitar_castigo_cartera(p_invoice_id uuid)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_usuario_id uuid;
  v_org_admin  uuid;
  v_org_user   uuid;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'UNAUTHORIZED';
  END IF;

  SELECT usuario_id INTO v_usuario_id FROM public.invoice WHERE id = p_invoice_id;
  IF v_usuario_id IS NULL THEN
    RAISE EXCEPTION 'INVOICE_NOT_FOUND';
  END IF;

  SELECT organizacion_id INTO v_org_admin FROM public.profiles WHERE id = auth.uid();
  SELECT organizacion_id INTO v_org_user FROM public.profiles WHERE id = v_usuario_id;

  IF NOT (
    v_usuario_id = auth.uid()
    OR public.is_same_hierarchy(v_usuario_id)
    OR (v_org_admin IS NOT NULL AND v_org_admin = v_org_user)
  ) THEN
    RAISE EXCEPTION 'UNAUTHORIZED';
  END IF;

  UPDATE public.invoice SET castigado = false WHERE id = p_invoice_id;

  RETURN json_build_object('success', true, 'invoice_id', p_invoice_id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_quitar_castigo_cartera(uuid) TO authenticated, service_role;

-- 2. RPC para listar todas las carteras castigadas de la organización / jerarquía (solo admin)
CREATE OR REPLACE FUNCTION public.admin_get_castigados()
RETURNS TABLE (
  invoice_id uuid,
  nombre_cliente text,
  apellido_cliente text,
  alias_cliente text,
  documento_cliente text,
  telefono_cliente text,
  nombre_vendedor text,
  vendedor_id uuid,
  saldo numeric,
  saldo_inicial numeric,
  created_at timestamptz,
  fecha_ultimo_pago date
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
AS $$
DECLARE
  v_org_id uuid;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'UNAUTHORIZED';
  END IF;

  SELECT p.organizacion_id INTO v_org_id
  FROM public.profiles p
  WHERE p.id = auth.uid();

  RETURN QUERY
  WITH RECURSIVE subordinates AS (
    SELECT p.id FROM public.profiles p WHERE p.superior_id = auth.uid()
    UNION ALL
    SELECT p.id FROM public.profiles p JOIN subordinates s ON p.superior_id = s.id
  ),
  all_users AS (
    SELECT id FROM subordinates
    UNION SELECT auth.uid()
    UNION SELECT p.id FROM public.profiles p WHERE v_org_id IS NOT NULL AND p.organizacion_id = v_org_id
  )
  SELECT
    i.id::uuid AS invoice_id,
    COALESCE(cl.nombre, '')::text AS nombre_cliente,
    COALESCE(cl.apellido, '')::text AS apellido_cliente,
    COALESCE(cl.alias, '')::text AS alias_cliente,
    COALESCE(cl.documento, '')::text AS documento_cliente,
    COALESCE(cl.telefono, '')::text AS telefono_cliente,
    COALESCE(pv.nombre, '')::text AS nombre_vendedor,
    i.usuario_id::uuid AS vendedor_id,
    COALESCE(i.saldo, 0)::numeric AS saldo,
    COALESCE(i.amount, 0)::numeric AS saldo_inicial,
    i.created_at::timestamptz AS created_at,
    (SELECT MAX(pay.payment_date)::date FROM public.payments pay WHERE pay.invoice_id = i.id AND pay.amount > 0) AS fecha_ultimo_pago
  FROM public.invoice i
  JOIN public.clients cl ON cl.id = i.client_id
  JOIN public.profiles pv ON pv.id = i.usuario_id
  WHERE i.usuario_id IN (SELECT id FROM all_users)
    AND COALESCE(i.castigado, false) = true
  ORDER BY i.created_at DESC;
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_get_castigados() TO authenticated, service_role;

-- 3. RPC ligero para que los vendedores descarguen/verifiquen documentos castigados de su organización (soporte offline + online)
CREATE OR REPLACE FUNCTION public.get_castigados_docs_org()
RETURNS TABLE (
  documento text,
  nombre text,
  apellido text
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
AS $$
DECLARE
  v_uid    uuid;
  v_org_id uuid;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED';
  END IF;

  SELECT p.organizacion_id INTO v_org_id
  FROM public.profiles p
  WHERE p.id = v_uid;

  RETURN QUERY
  SELECT DISTINCT ON (TRIM(cl.documento))
    TRIM(cl.documento)::text AS documento,
    COALESCE(cl.nombre, '')::text AS nombre,
    COALESCE(cl.apellido, '')::text AS apellido
  FROM public.invoice i
  JOIN public.clients cl ON cl.id = i.client_id
  JOIN public.profiles pv ON pv.id = i.usuario_id
  WHERE COALESCE(i.castigado, false) = true
    AND TRIM(COALESCE(cl.documento, '')) <> ''
    AND (
      (v_org_id IS NOT NULL AND pv.organizacion_id = v_org_id)
      OR (v_org_id IS NULL AND (i.usuario_id = v_uid OR public.is_same_hierarchy(i.usuario_id)))
    )
  ORDER BY TRIM(cl.documento), i.created_at DESC;
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_castigados_docs_org() TO authenticated, service_role;

-- 4. Actualizar create_sale para bloquear creación de ventas a documentos castigados en la organización
CREATE OR REPLACE FUNCTION public.create_sale(
  nombre              text,
  apellido            text,
  alias               text,
  email               text,
  telefono            text,
  direccion           text,
  documento           text,
  monto               numeric,
  vendedor_id         uuid,
  caja_id             uuid,
  plazo_id            integer,
  interes_id          integer,
  client_uuid         uuid DEFAULT NULL,
  latitud             numeric DEFAULT NULL,
  longitud            numeric DEFAULT NULL,
  previous_invoice_id uuid DEFAULT NULL,
  fecha               timestamptz DEFAULT NULL,
  periodicidad        text DEFAULT 'diario',
  num_cuotas          integer DEFAULT NULL,
  tasa_interes        numeric DEFAULT NULL,
  pago_adelantado     boolean DEFAULT false,
  foto_documento      text DEFAULT NULL,
  currency_code       text DEFAULT NULL
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
AS $func$
#variable_conflict use_column
DECLARE
  v_client_id          uuid;
  v_invoice_id         uuid;
  v_mov_id             uuid;
  v_adv_mov_id         uuid;
  v_adv_pay_id         uuid;
  v_plazo_val          text;
  v_interes_val        text;
  v_tasa               numeric;
  v_capital            numeric;
  v_interes_monto      numeric;
  v_total_factura      numeric;
  v_num_cuotas         integer;
  v_cuota_monto        numeric;
  v_cuota_resto        numeric;
  v_caja_estado        text;
  v_caja_currency      text;
  v_vendedor_currency  text;
  v_org_id             uuid;
  v_castigado_exists   boolean;
  v_vendedor_ok        boolean;
  v_fecha_efectiva     timestamptz;
  v_periodo            text;
  v_fecha_venc_cuota   date;
  v_proximo_recaudo    date;
  v_monto_adelantado   numeric;
  v_saldo_inicial_inv  numeric;
  v_op_currency        text;
  i                    integer;
BEGIN
  v_fecha_efectiva := COALESCE(create_sale.fecha, NOW());
  v_periodo := LOWER(COALESCE(create_sale.periodicidad, 'diario'));

  IF v_periodo NOT IN ('diario', 'semanal', 'mensual') THEN
    v_periodo := 'diario';
  END IF;

  -- 1. Idempotencia
  IF create_sale.client_uuid IS NOT NULL THEN
    SELECT m.id, i.id INTO v_mov_id, v_invoice_id
    FROM public.cash_movements m
    JOIN public.invoice i ON m.descripcion LIKE '%' || i.id::text || '%'
    WHERE m.client_uuid = create_sale.client_uuid
    LIMIT 1;

    IF v_mov_id IS NOT NULL THEN
      RETURN json_build_object(
        'success', true,
        'id_factura', v_invoice_id,
        'id_movimiento', v_mov_id,
        'idempotente', true
      );
    END IF;
  END IF;

  -- 2. Seguridad jerárquica
  IF create_sale.vendedor_id <> auth.uid() THEN
    SELECT public.is_same_hierarchy(create_sale.vendedor_id) INTO v_vendedor_ok;
    IF NOT v_vendedor_ok THEN
      RAISE EXCEPTION 'UNAUTHORIZED: no tienes permiso para crear ventas en nombre de ese vendedor';
    END IF;
  END IF;

  -- 3. Determinar moneda operativa y organización del vendedor
  SELECT COALESCE(p.currency_code, 'COP'), p.organizacion_id
  INTO v_vendedor_currency, v_org_id
  FROM public.profiles p
  WHERE p.id = create_sale.vendedor_id;

  v_op_currency := COALESCE(create_sale.currency_code, v_vendedor_currency, 'COP');

  -- 3.1 Bloqueo organizacional por cartera castigada
  IF TRIM(COALESCE(create_sale.documento, '')) <> '' THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.invoice inv
      JOIN public.clients cl ON cl.id = inv.client_id
      JOIN public.profiles pv ON pv.id = inv.usuario_id
      WHERE COALESCE(inv.castigado, false) = true
        AND TRIM(cl.documento) = TRIM(create_sale.documento)
        AND (
          (v_org_id IS NOT NULL AND pv.organizacion_id = v_org_id)
          OR (v_org_id IS NULL AND (inv.usuario_id = create_sale.vendedor_id OR public.is_same_hierarchy(inv.usuario_id)))
        )
    ) INTO v_castigado_exists;

    IF v_castigado_exists THEN
      RAISE EXCEPTION 'CLIENTE_CASTIGADO: El documento % pertenece a un cliente con cartera castigada en la organización. Solo un administrador puede habilitarlo nuevamente.', TRIM(create_sale.documento);
    END IF;
  END IF;

  -- 4. Validar caja y coherencia monetaria con la caja
  SELECT cj.estado, COALESCE(cj.currency_code, 'COP') INTO v_caja_estado, v_caja_currency
  FROM public.cajas cj
  WHERE cj.id = create_sale.caja_id AND cj.usuario_id = create_sale.vendedor_id;

  IF v_caja_estado IS NULL THEN
    RAISE EXCEPTION 'CAJA_NOT_FOUND: caja no encontrada o no pertenece al vendedor';
  END IF;

  IF v_caja_estado <> 'abierta' THEN
    RAISE EXCEPTION 'CAJA_CERRADA: debes abrir una caja antes de registrar una venta';
  END IF;

  IF v_caja_currency <> v_op_currency THEN
    RAISE EXCEPTION 'CURRENCY_MISMATCH: La moneda de la operación (%) no coincide con la moneda de la caja (%)', v_op_currency, v_caja_currency;
  END IF;

  -- 5. Validar monto
  IF create_sale.monto IS NULL OR create_sale.monto <= 0 THEN
    RAISE EXCEPTION 'MONTO_INVALIDO: el monto de la venta debe ser mayor que 0';
  END IF;

  -- 6. Cálculo de interés
  IF create_sale.tasa_interes IS NOT NULL AND create_sale.tasa_interes >= 0 THEN
    IF create_sale.tasa_interes > 1 THEN
      v_tasa := create_sale.tasa_interes / 100.0;
    ELSE
      v_tasa := create_sale.tasa_interes;
    END IF;
  ELSE
    SELECT cp.valor INTO v_interes_val
    FROM public.concepts cp WHERE cp.id = create_sale.interes_id;

    v_tasa := COALESCE(
      CASE 
        WHEN v_interes_val ~ '^\s*0\.' THEN (regexp_match(v_interes_val, '([0-9]+\.[0-9]+)'))[1]::numeric
        ELSE (regexp_match(v_interes_val, '([0-9]+(?:\.[0-9]+)?)'))[1]::numeric / 100.0
      END,
      0
    );
  END IF;

  v_capital := ROUND(create_sale.monto, 2);
  v_interes_monto := ROUND(v_capital * v_tasa, 2);
  v_total_factura := v_capital + v_interes_monto;

  -- 7. Cuotas
  IF create_sale.num_cuotas IS NOT NULL AND create_sale.num_cuotas >= 1 AND create_sale.num_cuotas <= 90 THEN
    v_num_cuotas := create_sale.num_cuotas;
  ELSE
    SELECT cp.valor INTO v_plazo_val
    FROM public.concepts cp WHERE cp.id = create_sale.plazo_id;

    v_num_cuotas := COALESCE(
      (regexp_match(v_plazo_val, '(\d+)'))[1]::integer,
      1
    );
  END IF;

  IF v_num_cuotas < 1 THEN v_num_cuotas := 1; END IF;
  IF v_num_cuotas > 90 THEN v_num_cuotas := 90; END IF;

  v_cuota_monto := FLOOR(v_total_factura / v_num_cuotas);
  v_cuota_resto := v_total_factura - (v_cuota_monto * (v_num_cuotas - 1));

  -- 8. Cliente: sin restricción de ciudad/municipio
  SELECT cl.id INTO v_client_id
  FROM public.clients cl
  WHERE cl.documento = create_sale.documento
    AND cl.vendedor_id = create_sale.vendedor_id
  LIMIT 1;

  IF v_client_id IS NULL THEN
    INSERT INTO public.clients (
      nombre, apellido, alias, email, telefono, direccion, documento, vendedor_id,
      latitud, longitud, foto_documento_path
    ) VALUES (
      create_sale.nombre,
      create_sale.apellido,
      create_sale.alias,
      create_sale.email,
      create_sale.telefono,
      create_sale.direccion,
      create_sale.documento,
      create_sale.vendedor_id,
      create_sale.latitud,
      create_sale.longitud,
      create_sale.foto_documento
    )
    RETURNING clients.id INTO v_client_id;
  ELSE
    UPDATE public.clients AS cl SET
      nombre              = create_sale.nombre,
      apellido            = create_sale.apellido,
      alias               = create_sale.alias,
      email               = COALESCE(NULLIF(create_sale.email, ''), cl.email),
      telefono            = COALESCE(NULLIF(create_sale.telefono, ''), cl.telefono),
      direccion           = COALESCE(NULLIF(create_sale.direccion, ''), cl.direccion),
      latitud             = COALESCE(create_sale.latitud, cl.latitud),
      longitud            = COALESCE(create_sale.longitud, cl.longitud),
      foto_documento_path = COALESCE(create_sale.foto_documento, cl.foto_documento_path)
    WHERE cl.id = v_client_id;
  END IF;

  -- 9. Factura con moneda explícita
  v_monto_adelantado := CASE WHEN create_sale.pago_adelantado THEN v_cuota_monto ELSE 0 END;
  v_saldo_inicial_inv := v_total_factura - v_monto_adelantado;

  INSERT INTO public.invoice (
    client_id, amount, saldo, status, usuario_id, plazo_id, interes_id,
    capital_amount, interest_amount, latitud, longitud, previous_invoice_id,
    periodicidad, num_cuotas, tasa_interes, pago_adelantado, created_at, currency_code
  ) VALUES (
    v_client_id,
    v_total_factura,
    v_saldo_inicial_inv,
    CASE WHEN v_saldo_inicial_inv <= 0 THEN 'pagado' ELSE 'pendiente' END,
    create_sale.vendedor_id,
    create_sale.plazo_id,
    create_sale.interes_id,
    v_capital,
    v_interes_monto,
    create_sale.latitud,
    create_sale.longitud,
    create_sale.previous_invoice_id,
    v_periodo,
    v_num_cuotas,
    ROUND(v_tasa * 100, 2),
    COALESCE(create_sale.pago_adelantado, false),
    v_fecha_efectiva,
    v_op_currency
  )
  RETURNING invoice.id INTO v_invoice_id;

  -- 10. Cuotas con moneda
  FOR i IN 1..v_num_cuotas LOOP
    IF v_periodo = 'semanal' THEN
      v_fecha_venc_cuota := (v_fecha_efectiva::date + (i * INTERVAL '7 days'))::date;
    ELSIF v_periodo = 'mensual' THEN
      v_fecha_venc_cuota := (v_fecha_efectiva::date + (i * INTERVAL '1 month'))::date;
    ELSE
      v_fecha_venc_cuota := (v_fecha_efectiva::date + (i * INTERVAL '1 day'))::date;
    END IF;

    IF i = 1 THEN
      v_proximo_recaudo := v_fecha_venc_cuota;
    END IF;

    INSERT INTO public.cuotas (
      invoice_id,
      numero,
      fecha_vencimiento,
      monto,
      estado,
      monto_pagado,
      currency_code
    ) VALUES (
      v_invoice_id,
      i,
      v_fecha_venc_cuota,
      CASE WHEN i = v_num_cuotas THEN v_cuota_resto ELSE v_cuota_monto END,
      CASE WHEN i = 1 AND create_sale.pago_adelantado THEN 'pagada' ELSE 'pendiente' END,
      CASE WHEN i = 1 AND create_sale.pago_adelantado THEN v_cuota_monto ELSE 0 END,
      v_op_currency
    );
  END LOOP;

  -- 11. Movimiento de Caja de la Venta (con moneda)
  INSERT INTO public.cash_movements (
    caja_id, tipo, descripcion, monto, fecha, client_uuid, currency_code
  ) VALUES (
    create_sale.caja_id,
    'venta',
    'Venta factura ' || v_invoice_id::text,
    v_capital,
    v_fecha_efectiva,
    create_sale.client_uuid,
    v_op_currency
  )
  RETURNING cash_movements.id INTO v_mov_id;

  -- Actualizar Saldo de Caja
  UPDATE public.cajas AS ca
    SET saldo_final = COALESCE(ca.saldo_final, ca.saldo_inicial, 0) - v_capital
    WHERE ca.id = create_sale.caja_id;

  -- 12. Manejo de Pago Adelantado
  IF create_sale.pago_adelantado AND v_cuota_monto > 0 THEN
    INSERT INTO public.payments (
      invoice_id, client_id, amount, payment_date, method, client_uuid, currency_code
    ) VALUES (
      v_invoice_id,
      v_client_id,
      v_cuota_monto,
      v_proximo_recaudo,
      'pago_adelantado',
      CASE WHEN create_sale.client_uuid IS NOT NULL THEN
        ('00000000-0000-4000-9000-' || SUBSTRING(create_sale.client_uuid::text, 25))::uuid
      ELSE NULL END,
      v_op_currency
    )
    RETURNING id INTO v_adv_pay_id;

    INSERT INTO public.cash_movements (
      caja_id, tipo, descripcion, monto, fecha, client_uuid, currency_code
    ) VALUES (
      create_sale.caja_id,
      'pago',
      'Cobro anticipado cuota #1 factura ' || v_invoice_id::text,
      v_cuota_monto,
      v_proximo_recaudo,
      CASE WHEN create_sale.client_uuid IS NOT NULL THEN
        ('00000000-0000-4000-9000-' || SUBSTRING(create_sale.client_uuid::text, 25))::uuid
      ELSE NULL END,
      v_op_currency
    )
    RETURNING id INTO v_adv_mov_id;

    UPDATE public.cuotas
      SET payment_id = v_adv_pay_id
      WHERE invoice_id = v_invoice_id AND numero = 1;
  END IF;

  RETURN json_build_object(
    'success', true,
    'id_factura', v_invoice_id,
    'id_movimiento', v_mov_id,
    'client_id', v_client_id,
    'capital', v_capital,
    'interes', v_interes_monto,
    'total', v_total_factura,
    'num_cuotas', v_num_cuotas,
    'valor_cuota', v_cuota_monto,
    'periodicidad', v_periodo,
    'currency_code', v_op_currency
  );
END;
$func$;

GRANT EXECUTE ON FUNCTION public.create_sale(text, text, text, text, text, text, text, numeric, uuid, uuid, integer, integer, uuid, numeric, numeric, uuid, timestamptz, text, integer, numeric, boolean, text, text) TO authenticated, service_role;
