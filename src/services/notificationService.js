// src/services/notificationService.js
import { Platform, PermissionsAndroid } from 'react-native';
import { supabase, ensureAuthenticatedSession } from '../lib/supabase';
import { formatCurrency } from '../utils/currency';
import { eventBus, EVENTS } from '../utils/eventBus';

let messagingModule = null;
try {
  messagingModule = require('@react-native-firebase/messaging').default;
} catch {
  messagingModule = null;
}

/**
 * Solicita permisos de notificación y registra el token FCM en Supabase (profiles.fcm_token).
 */
export async function registerFcmToken() {
  if (!messagingModule) return null;
  try {
    if (Platform.OS === 'android' && Platform.Version >= 33) {
      const granted = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
      );
      if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
        return null;
      }
    }

    const authStatus = await messagingModule().requestPermission();
    const enabled =
      authStatus === messagingModule.AuthorizationStatus.AUTHORIZED ||
      authStatus === messagingModule.AuthorizationStatus.PROVISIONAL;

    if (!enabled) return null;

    const token = await messagingModule().getToken();
    if (token) {
      await ensureAuthenticatedSession();
      await supabase.rpc('save_user_fcm_token', { p_token: token });
    }
    return token;
  } catch (err) {
    console.log('[NotificationService] Error registrando FCM token:', err?.message || err);
    return null;
  }
}

/**
 * Limpia el token FCM del usuario actual al cerrar sesión.
 */
export async function clearFcmToken() {
  try {
    await ensureAuthenticatedSession();
    await supabase.rpc('save_user_fcm_token', { p_token: null });
  } catch (err) {
    console.log('[NotificationService] Error limpiando FCM token:', err?.message || err);
  }
}

function handleIncomingRemoteMessage(remoteMessage) {
  const data = remoteMessage?.data || {};
  if (!data.type) return;

  if (data.type === 'SALE_AUTH_REQUEST') {
    eventBus.emit(EVENTS.SALE_AUTH_REQUEST_RECEIVED, {
      id: data.requestId,
      tipo_operacion: data.tipoOperacion || 'venta',
      vendedor_id: data.vendedorId,
      vendedor_nombre: data.vendedorNombre || 'Vendedor',
      documento: data.documento || '',
      cliente_nombre: data.clienteNombre || '',
      descripcion: data.descripcion || '',
      monto: parseFloat(data.monto) || 0,
      interes: parseFloat(data.interes) || 0,
      num_cuotas: parseInt(data.numCuotas, 10) || 30,
      currency_code: data.currencyCode || 'COP',
    });
  } else if (data.type === 'SALE_AUTH_RESPONSE') {
    eventBus.emit(EVENTS.SALE_AUTH_RESPONSE_RECEIVED, {
      id: data.requestId,
      estado: data.estado,
      motivo_rechazo: data.motivo || '',
    });
  }
}

/**
 * Configura listeners de FCM (primer plano, notificación abierta desde background/quit y refresh de token).
 * Retorna función de limpieza.
 */
export function setupNotificationListeners() {
  if (!messagingModule) return () => {};

  const unsubOnMessage = messagingModule().onMessage(async (remoteMessage) => {
    handleIncomingRemoteMessage(remoteMessage);
  });

  const unsubOpened = messagingModule().onNotificationOpenedApp((remoteMessage) => {
    handleIncomingRemoteMessage(remoteMessage);
  });

  const unsubTokenRefresh = messagingModule().onTokenRefresh(async (newToken) => {
    try {
      await ensureAuthenticatedSession();
      await supabase.rpc('save_user_fcm_token', { p_token: newToken });
    } catch {}
  });

  messagingModule()
    .getInitialNotification()
    .then((remoteMessage) => {
      if (remoteMessage) {
        handleIncomingRemoteMessage(remoteMessage);
      }
    })
    .catch(() => {});

  return () => {
    try { unsubOnMessage(); } catch {}
    try { unsubOpened(); } catch {}
    try { unsubTokenRefresh(); } catch {}
  };
}

/**
 * Envía push a través de la Edge Function send-sale-auth-push (no bloqueante si aún no está desplegada).
 */
async function sendPushNotification({ targetUserId, fcmToken, title, message, data }) {
  try {
    await supabase.functions.invoke('send-sale-auth-push', {
      body: {
        targetUserId,
        fcmToken,
        title,
        message,
        data,
      },
    });
  } catch (err) {
    console.log('[NotificationService] Push notice:', err?.message || err);
  }
}

/**
 * Vendedor: crea solicitud de autorización online y notifica al Administrador vía FCM.
 */
export async function requestOnlineSaleAuthorization({
  tipoOperacion = 'venta',
  documento = '',
  clienteNombre = '',
  descripcion = '',
  monto,
  interes = 0,
  numCuotas = 30,
  currencyCode = 'COP',
}) {
  await ensureAuthenticatedSession();
  const isGasto = tipoOperacion === 'gasto';
  const { data, error } = await supabase.rpc('create_sale_auth_request', {
    p_documento: documento || '',
    p_cliente_nombre: clienteNombre || '',
    p_monto: Number(monto) || 0,
    p_interes: Number(interes) || 0,
    p_num_cuotas: parseInt(numCuotas, 10) || 30,
    p_currency_code: currencyCode || 'COP',
    p_tipo_operacion: isGasto ? 'gasto' : 'venta',
    p_descripcion: descripcion || '',
  });

  if (error) {
    throw new Error(error.message || 'Error al crear solicitud de autorización');
  }
  if (!data?.success || !data?.request) {
    throw new Error(data?.error || 'No se pudo enviar la solicitud al administrador');
  }

  const req = data.request;
  const formattedMonto = formatCurrency(req.monto, req.currency_code || currencyCode);

  await sendPushNotification({
    targetUserId: req.admin_id,
    fcmToken: data.admin_fcm_token,
    title: isGasto ? 'Solicitud de autorización de gasto' : 'Solicitud de autorización de venta',
    message: isGasto
      ? `${data.vendedor_nombre || 'Un vendedor'} solicita aprobar gasto por ${formattedMonto}${descripcion ? ` (${descripcion})` : ''}`
      : `${data.vendedor_nombre || 'Un vendedor'} solicita aprobar venta por ${formattedMonto} (Doc: ${req.documento})`,
    data: {
      type: 'SALE_AUTH_REQUEST',
      requestId: req.id,
      tipoOperacion: isGasto ? 'gasto' : 'venta',
      vendedorId: req.vendedor_id,
      vendedorNombre: data.vendedor_nombre || 'Vendedor',
      documento: req.documento,
      clienteNombre: req.cliente_nombre || '',
      descripcion: req.descripcion || '',
      monto: req.monto,
      interes: req.interes,
      numCuotas: req.num_cuotas,
      currencyCode: req.currency_code,
    },
  });

  return req;
}

/**
 * Admin: autoriza o deniega la solicitud y notifica al Vendedor vía FCM.
 */
export async function respondSaleAuthorization(requestId, aprobado, motivo = '') {
  await ensureAuthenticatedSession();
  const { data, error } = await supabase.rpc('respond_sale_auth_request', {
    p_request_id: requestId,
    p_aprobado: !!aprobado,
    p_motivo: motivo ? String(motivo).trim() : null,
  });

  if (error) {
    throw new Error(error.message || 'Error al responder solicitud');
  }
  if (!data?.success || !data?.request) {
    throw new Error(data?.error || 'No se pudo procesar la respuesta');
  }

  const req = data.request;
  const formattedMonto = formatCurrency(req.monto, req.currency_code || 'COP');
  const isGasto = req.tipo_operacion === 'gasto';
  const opLabel = isGasto ? 'gasto' : 'venta';

  await sendPushNotification({
    targetUserId: req.vendedor_id,
    fcmToken: data.vendedor_fcm_token,
    title: aprobado ? `${isGasto ? 'Gasto' : 'Venta'} autorizado` : `${isGasto ? 'Gasto' : 'Venta'} denegado`,
    message: aprobado
      ? `Tu ${opLabel} por ${formattedMonto} fue autorizado. Ya puedes registrarlo.`
      : `Tu ${opLabel} por ${formattedMonto} fue denegado.${motivo ? ` Motivo: ${motivo}` : ''}`,
    data: {
      type: 'SALE_AUTH_RESPONSE',
      requestId: req.id,
      estado: req.estado,
      motivo: req.motivo_rechazo || '',
    },
  });

  return req;
}

/**
 * Admin: obtiene solicitudes pendientes por responder.
 */
export async function getPendingSaleAuthorizations() {
  try {
    await ensureAuthenticatedSession();
    const { data, error } = await supabase.rpc('get_pending_sale_auth_requests');
    if (error) return [];
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

/**
 * Vendedor: escucha en tiempo real (Supabase Realtime) la respuesta del administrador a su solicitud.
 */
export function subscribeToSaleAuthRequest(requestId, onUpdate) {
  if (!requestId) return () => {};

  const channel = supabase
    .channel(`sale_auth_${requestId}`)
    .on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'sale_authorization_requests',
        filter: `id=eq.${requestId}`,
      },
      (payload) => {
        if (payload?.new) {
          onUpdate(payload.new);
        }
      }
    )
    .subscribe();

  return () => {
    try {
      supabase.removeChannel(channel);
    } catch {}
  };
}
