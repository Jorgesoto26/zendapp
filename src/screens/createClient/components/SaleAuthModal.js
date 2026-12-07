// src/screens/createClient/components/SaleAuthModal.js
import React, { useState, useEffect, useMemo } from 'react';
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
} from 'react-native';
import Icon from 'react-native-vector-icons/FontAwesome';
import Clipboard from '@react-native-clipboard/clipboard';
import NetInfo from '@react-native-community/netinfo';
import { zendapp } from '../../../theme/zendappTheme';
import { apple } from '../../../theme/appleTheme';
import { formatCurrency } from '../../../utils/currency';
import {
  getCurrentFechaHoraBucket,
  serializeSaleAuthRequest,
  getTokenAttemptsInfo,
  verifyOfflineSaleToken,
} from '../../../services/saleAuthTokenService';
import {
  requestOnlineSaleAuthorization,
  subscribeToSaleAuthRequest,
} from '../../../services/notificationService';
import { eventBus, EVENTS } from '../../../utils/eventBus';

export default function SaleAuthModal({
  visible,
  onClose,
  onAuthorized,
  onRequestOnlineAuth,
  saleParams,
}) {
  const [isConnected, setIsConnected] = useState(true);
  const [step, setStep] = useState('choose'); // 'choose' | 'offline_token' | 'waiting_online' | 'rejected_online'
  const [onlineRequestId, setOnlineRequestId] = useState(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [fechaHora, setFechaHora] = useState(getCurrentFechaHoraBucket());
  const [nonce, setNonce] = useState(1);
  const [tokenInput, setTokenInput] = useState('');
  const [copiedJson, setCopiedJson] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [requestingOnline, setRequestingOnline] = useState(false);
  const [attemptInfo, setAttemptInfo] = useState({
    attemptsUsed: 0,
    attemptsRemaining: 3,
    locked: false,
  });
  const [errorMsg, setErrorMsg] = useState('');

  const {
    tipoOperacion = 'venta',
    vendedorId = '',
    documento = '',
    clienteNombre = '',
    descripcion = '',
    monto = 0,
    maxVenta = 0,
    interes = 0,
    numCuotas = 0,
    currencyCode = 'COP',
  } = saleParams || {};
  const isGasto = tipoOperacion === 'gasto';

  useEffect(() => {
    if (!visible) return;
    setStep('choose');
    setOnlineRequestId(null);
    setRejectionReason('');
    setFechaHora(getCurrentFechaHoraBucket());
    setNonce(1);
    setTokenInput('');
    setCopiedJson(false);
    setErrorMsg('');
    setRequestingOnline(false);

    NetInfo.fetch()
      .then((state) => {
        const online = !!state.isConnected && state.isInternetReachable !== false;
        setIsConnected(online);
        if (!online) setStep('offline_token');
      })
      .catch(() => setIsConnected(false));
  }, [visible]);

  const currentParams = useMemo(
    () => ({
      tipoOperacion,
      vendedorId,
      documento,
      descripcion,
      monto,
      interes,
      numCuotas,
      currencyCode,
      fechaHora,
      nonce,
    }),
    [tipoOperacion, vendedorId, documento, descripcion, monto, interes, numCuotas, currencyCode, fechaHora, nonce]
  );

  useEffect(() => {
    if (!visible || step !== 'offline_token') return;
    getTokenAttemptsInfo(currentParams).then(setAttemptInfo);
  }, [visible, step, currentParams]);

  const handleCopyJson = () => {
    const jsonStr = serializeSaleAuthRequest(currentParams);
    Clipboard.setString(jsonStr);
    setCopiedJson(true);
    setTimeout(() => setCopiedJson(false), 2200);
  };

  const handleRegenerateRequest = () => {
    setNonce((prev) => prev + 1);
    setFechaHora(getCurrentFechaHoraBucket());
    setTokenInput('');
    setErrorMsg('');
    setCopiedJson(false);
  };

  const handleVerifyToken = async () => {
    if (verifying || attemptInfo.locked) return;
    setErrorMsg('');
    setVerifying(true);
    try {
      const res = await verifyOfflineSaleToken(currentParams, tokenInput);
      if (res.valid) {
        onAuthorized({
          type: 'offline_token',
          token: res.token,
          fechaHora,
          nonce,
        });
      } else {
        setErrorMsg(res.error || 'Token inválido.');
        setAttemptInfo({
          attemptsUsed: res.attemptsUsed ?? attemptInfo.attemptsUsed,
          attemptsRemaining: res.attemptsRemaining ?? attemptInfo.attemptsRemaining,
          locked: !!res.locked,
        });
      }
    } finally {
      setVerifying(false);
    }
  };

  useEffect(() => {
    if (!visible || step !== 'waiting_online' || !onlineRequestId) return;

    const handleResponse = (estado, motivo = '') => {
      if (estado === 'aprobada') {
        onAuthorized({ type: 'online', requestId: onlineRequestId });
      } else if (estado === 'rechazada') {
        setRejectionReason(motivo || '');
        setStep('rejected_online');
      }
    };

    const unsubRealtime = subscribeToSaleAuthRequest(onlineRequestId, (row) => {
      if (row?.estado) {
        handleResponse(row.estado, row.motivo_rechazo || '');
      }
    });

    const unsubBus = eventBus.on(EVENTS.SALE_AUTH_RESPONSE_RECEIVED, (evt) => {
      if (evt?.id === onlineRequestId && evt?.estado) {
        handleResponse(evt.estado, evt.motivo_rechazo || '');
      }
    });

    return () => {
      unsubRealtime();
      unsubBus();
    };
  }, [visible, step, onlineRequestId, onAuthorized]);

  const handleOnlinePress = async () => {
    if (requestingOnline) return;
    setErrorMsg('');
    setRequestingOnline(true);
    try {
      if (onRequestOnlineAuth) {
        await onRequestOnlineAuth(currentParams);
        return;
      }
      const req = await requestOnlineSaleAuthorization({
        tipoOperacion,
        documento,
        clienteNombre,
        descripcion,
        monto,
        interes,
        numCuotas,
        currencyCode,
      });
      setOnlineRequestId(req.id);
      setStep('waiting_online');
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo enviar la solicitud al administrador.');
    } finally {
      setRequestingOnline(false);
    }
  };

  const hourLabel = (fechaHora.split('-')[3] || '00') + ':00';

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.overlay}
      >
        <View style={styles.sheet}>
          {/* Header */}
          <View style={styles.header}>
            <View style={styles.headerIcon}>
              <Icon name="exclamation-triangle" size={16} color="#D97706" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>
                {isGasto ? 'Límite de gasto excedido' : 'Límite de venta excedido'}
              </Text>
              <Text style={styles.subtitle}>
                Supera tu tope permitido ({formatCurrency(maxVenta, currencyCode)})
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
              <Icon name="times" size={18} color={apple.colors.secondaryLabel} />
            </TouchableOpacity>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
            {/* Resumen de la operación */}
            <View style={styles.summaryCard}>
              <View style={styles.summaryRow}>
                <Text style={styles.summaryLabel}>Valor solicitado:</Text>
                <Text style={[styles.summaryVal, { color: zendapp.colors.primary }]}>
                  {formatCurrency(monto, currencyCode)}
                </Text>
              </View>
              {isGasto ? (
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>Concepto / Descripción:</Text>
                  <Text style={styles.summaryVal} numberOfLines={1}>
                    {descripcion || 'Sin descripción'}
                  </Text>
                </View>
              ) : (
                <>
                  <View style={styles.summaryRow}>
                    <Text style={styles.summaryLabel}>Documento:</Text>
                    <Text style={styles.summaryVal}>{documento}</Text>
                  </View>
                  <View style={styles.summaryRow}>
                    <Text style={styles.summaryLabel}>Cuotas / Interés:</Text>
                    <Text style={styles.summaryVal}>
                      {numCuotas} cuotas · {interes}%
                    </Text>
                  </View>
                </>
              )}
            </View>

            {step === 'choose' ? (
              <View style={{ gap: 10 }}>
                {isConnected ? (
                  <TouchableOpacity
                    style={styles.primaryBtn}
                    onPress={handleOnlinePress}
                    disabled={requestingOnline}
                    activeOpacity={0.7}
                  >
                    {requestingOnline ? (
                      <ActivityIndicator size="small" color="#FFFFFF" style={{ marginRight: 8 }} />
                    ) : (
                      <Icon name="bell" size={14} color="#FFFFFF" style={{ marginRight: 8 }} />
                    )}
                    <Text style={styles.primaryBtnText}>
                      Solicitar autorización al Administrador
                    </Text>
                  </TouchableOpacity>
                ) : null}

                {errorMsg ? <Text style={styles.errorText}>{errorMsg}</Text> : null}

                <TouchableOpacity
                  style={styles.secondaryBtn}
                  onPress={() => {
                    setErrorMsg('');
                    setStep('offline_token');
                  }}
                  activeOpacity={0.7}
                >
                  <Icon name="key" size={14} color={zendapp.colors.primary} style={{ marginRight: 8 }} />
                  <Text style={styles.secondaryBtnText}>
                    Autorizar con Token (Sin conexión)
                  </Text>
                </TouchableOpacity>
              </View>
            ) : step === 'waiting_online' ? (
              <View style={styles.waitingBox}>
                <ActivityIndicator size="large" color={zendapp.colors.primary} style={{ marginBottom: 12 }} />
                <Text style={styles.waitingTitle}>Esperando autorización...</Text>
                <Text style={styles.waitingDesc}>
                  Se notificó a tu administrador. En cuanto apruebe o deniegue la solicitud, esta pantalla se actualizará automáticamente.
                </Text>
                <TouchableOpacity
                  style={[styles.secondaryBtn, { marginTop: 14, width: '100%' }]}
                  onPress={() => setStep('offline_token')}
                  activeOpacity={0.7}
                >
                  <Icon name="key" size={14} color={zendapp.colors.primary} style={{ marginRight: 8 }} />
                  <Text style={styles.secondaryBtnText}>Usar Token Offline en su lugar</Text>
                </TouchableOpacity>
              </View>
            ) : step === 'rejected_online' ? (
              <View style={styles.rejectedBox}>
                <Icon name="times-circle" size={32} color="#DC2626" style={{ marginBottom: 8 }} />
                <Text style={styles.rejectedTitle}>Autorización denegada</Text>
                <Text style={styles.rejectedDesc}>
                  {rejectionReason
                    ? `Motivo: ${rejectionReason}`
                    : 'El administrador no autorizó esta venta por el monto solicitado.'}
                </Text>
                <TouchableOpacity
                  style={[styles.primaryBtn, { width: '100%', marginTop: 12 }]}
                  onPress={onClose}
                  activeOpacity={0.7}
                >
                  <Text style={styles.primaryBtnText}>Ajustar monto de la venta</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View>
                {/* Opción 1: Exportar JSON para copiar */}
                <View style={styles.optionBox}>
                  <Text style={styles.optionTitle}>Opción 1: Enviar datos por mensaje</Text>
                  <Text style={styles.optionDesc}>
                    Copia los datos de la venta y envíalos a tu administrador para que genere el token.
                  </Text>
                  <TouchableOpacity
                    style={[styles.copyJsonBtn, copiedJson && styles.copyJsonBtnSuccess]}
                    onPress={handleCopyJson}
                    activeOpacity={0.6}
                  >
                    <Icon
                      name={copiedJson ? 'check' : 'copy'}
                      size={13}
                      color="#FFFFFF"
                      style={{ marginRight: 6 }}
                    />
                    <Text style={styles.copyJsonBtnText}>
                      {copiedJson ? '¡Datos copiados!' : 'Copiar datos (JSON)'}
                    </Text>
                  </TouchableOpacity>
                </View>

                {/* Opción 2: Datos para llamada */}
                <View style={styles.optionBox}>
                  <Text style={styles.optionTitle}>Opción 2: Dictar datos por llamada</Text>
                  <Text style={styles.callParamsText}>
                    {isGasto
                      ? `Tipo: Gasto  ·  Valor: ${formatCurrency(monto, currencyCode)}\nConcepto: ${descripcion || 'Sin descripción'}\nSolicitud #${nonce} (${hourLabel})`
                      : `Doc: ${documento}  ·  Valor: ${formatCurrency(monto, currencyCode)}\nInterés: ${interes}%  ·  Cuotas: ${numCuotas}  ·  Solicitud #${nonce} (${hourLabel})`}
                  </Text>
                </View>

                {/* Input del token de 8 dígitos */}
                <View style={styles.tokenInputSection}>
                  <View style={styles.tokenHeaderRow}>
                    <Text style={styles.tokenLabel}>Ingresa el Token de 8 dígitos</Text>
                    <Text
                      style={[
                        styles.attemptsBadge,
                        attemptInfo.attemptsRemaining <= 1 && { color: '#DC2626' },
                      ]}
                    >
                      {`Intentos: ${attemptInfo.attemptsRemaining}/3`}
                    </Text>
                  </View>

                  <TextInput
                    style={[
                      styles.tokenInput,
                      attemptInfo.locked && { backgroundColor: '#F2F4F7', color: '#98A2B3' },
                    ]}
                    value={tokenInput}
                    onChangeText={(val) => {
                      setTokenInput(val.replace(/[^0-9]/g, '').slice(0, 8));
                      setErrorMsg('');
                    }}
                    keyboardType="numeric"
                    maxLength={8}
                    placeholder="00000000"
                    placeholderTextColor="#98A2B3"
                    editable={!attemptInfo.locked}
                  />

                  {errorMsg ? <Text style={styles.errorText}>{errorMsg}</Text> : null}

                  {attemptInfo.locked ? (
                    <TouchableOpacity
                      style={styles.regenerateBtn}
                      onPress={handleRegenerateRequest}
                      activeOpacity={0.65}
                    >
                      <Icon name="refresh" size={14} color="#FFFFFF" style={{ marginRight: 7 }} />
                      <Text style={styles.regenerateBtnText}>
                        Generar nueva solicitud (#{nonce + 1})
                      </Text>
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity
                      style={[
                        styles.verifyBtn,
                        (verifying || tokenInput.length !== 8) && { opacity: 0.6 },
                      ]}
                      onPress={handleVerifyToken}
                      disabled={verifying || tokenInput.length !== 8}
                      activeOpacity={0.65}
                    >
                      {verifying ? (
                        <ActivityIndicator size="small" color="#FFFFFF" />
                      ) : (
                        <>
                          <Icon name="check" size={14} color="#FFFFFF" style={{ marginRight: 7 }} />
                          <Text style={styles.verifyBtnText}>
                            {isGasto ? 'Validar Token y Registrar Gasto' : 'Validar Token y Crear Venta'}
                          </Text>
                        </>
                      )}
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(16, 24, 40, 0.55)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    maxHeight: '90%',
    paddingBottom: 22,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderColor: '#EAECF0',
    gap: 10,
  },
  headerIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#FEF3C7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 16,
    fontWeight: '800',
    color: '#101828',
  },
  subtitle: {
    fontSize: 12,
    color: '#667085',
    marginTop: 1,
  },
  closeBtn: {
    padding: 6,
  },
  content: {
    paddingHorizontal: 18,
    paddingTop: 14,
  },
  summaryCard: {
    backgroundColor: '#F8F9FA',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#EAECF0',
    gap: 6,
    marginBottom: 14,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  summaryLabel: {
    fontSize: 12,
    color: '#667085',
  },
  summaryVal: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1D2939',
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: zendapp.colors.primary,
    borderRadius: 12,
    height: 46,
  },
  primaryBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FEF2F2',
    borderWidth: 1.5,
    borderColor: '#FECACA',
    borderRadius: 12,
    height: 46,
  },
  secondaryBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: zendapp.colors.primary,
  },
  optionBox: {
    backgroundColor: '#F8F9FA',
    borderWidth: 1,
    borderColor: '#EAECF0',
    borderRadius: 12,
    padding: 12,
    marginBottom: 10,
  },
  optionTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#101828',
    marginBottom: 3,
  },
  optionDesc: {
    fontSize: 12,
    color: '#667085',
    marginBottom: 8,
    lineHeight: 16,
  },
  copyJsonBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#1D2939',
    borderRadius: 9,
    height: 38,
  },
  copyJsonBtnSuccess: {
    backgroundColor: '#16A34A',
  },
  copyJsonBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  callParamsText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#344054',
    lineHeight: 18,
  },
  tokenInputSection: {
    marginTop: 4,
  },
  tokenHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  tokenLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: '#101828',
  },
  attemptsBadge: {
    fontSize: 12,
    fontWeight: '700',
    color: '#026AA2',
  },
  tokenInput: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#D0D5DD',
    borderRadius: 12,
    height: 50,
    textAlign: 'center',
    fontSize: 22,
    fontWeight: '800',
    letterSpacing: 5,
    color: '#101828',
  },
  errorText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#DC2626',
    marginTop: 6,
  },
  verifyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#16A34A',
    borderRadius: 12,
    height: 46,
    marginTop: 12,
  },
  verifyBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  regenerateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#D97706',
    borderRadius: 12,
    height: 46,
    marginTop: 12,
  },
  regenerateBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  waitingBox: {
    backgroundColor: '#F8F9FA',
    borderWidth: 1,
    borderColor: '#EAECF0',
    borderRadius: 14,
    padding: 18,
    alignItems: 'center',
  },
  waitingTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: '#101828',
    marginBottom: 6,
  },
  waitingDesc: {
    fontSize: 12,
    color: '#667085',
    textAlign: 'center',
    lineHeight: 17,
  },
  rejectedBox: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 14,
    padding: 18,
    alignItems: 'center',
  },
  rejectedTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#991B1B',
    marginBottom: 6,
  },
  rejectedDesc: {
    fontSize: 13,
    color: '#7F1D1D',
    textAlign: 'center',
    lineHeight: 18,
  },
});
