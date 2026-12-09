// src/screens/billing/SuspendedAccountScreen.js
import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  TextInput,
  ActivityIndicator,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Icon from 'react-native-vector-icons/FontAwesome';
import Clipboard from '@react-native-clipboard/clipboard';
import Toast from 'react-native-toast-message';
import { useAuth } from '../../context/AuthContext';
import { confirmBillingPayment } from '../../services/billingService';
import {
  fetchCopExchangeRates,
  convertFromCop,
  formatConvertedCurrency,
} from '../../services/currencyService';
import { uploadEvidence } from '../../services/multimediaService';
import { FormatMoneyDecimales } from '../../utils/utilities';
import { zendapp } from '../../theme/zendappTheme';
import { appAlert } from '../../components/AppAlert';
import BillingEvidencePicker from '../../components/BillingEvidencePicker';
import EvidencePreviewModal from '../../components/EvidencePreviewModal';
import { useTranslation } from '../../i18n';

export default function SuspendedAccountScreen() {
  const { t } = useTranslation();
  const { billingStatus, signOut, refreshBillingStatus, rol } = useAuth() || {};
  const [evidence, setEvidence] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [showEvidenceViewer, setShowEvidenceViewer] = useState(false);
  const [selectedAccountId, setSelectedAccountId] = useState(null);
  const [exchangeRates, setExchangeRates] = useState({ rates: { COP: 1 }, updatedAt: null });

  useEffect(() => {
    fetchCopExchangeRates().then(setExchangeRates).catch(() => {});
  }, []);

  const cuentasBancarias = React.useMemo(() => {
    const list = Array.isArray(billingStatus?.cuentas_bancarias)
      ? billingStatus.cuentas_bancarias.filter((c) => c && c.numero_cuenta)
      : [];
    if (list.length > 0) return list;
    const cfg = billingStatus?.config || {};
    if (cfg.banco && cfg.numero_cuenta) {
      return [
        {
          id: 'default',
          banco: cfg.banco,
          tipo_cuenta: cfg.tipo_cuenta || 'Ahorros',
          numero_cuenta: cfg.numero_cuenta,
          titular_cuenta: cfg.titular_cuenta || '',
          nit_titular: cfg.nit_titular || '',
        },
      ];
    }
    return [];
  }, [billingStatus?.cuentas_bancarias, billingStatus?.config]);

  const selectedAccount =
    cuentasBancarias.find((c) => c.id === selectedAccountId) || cuentasBancarias[0] || null;

  const config = billingStatus?.config || {};
  const factura = billingStatus?.factura_actual;
  const diaFacturacion = config.dia_facturacion || 28;
  const numRutas = factura
    ? Number(factura.num_vendedores || 0)
    : Number(billingStatus?.num_rutas_activas || 0);
  const total = factura
    ? Number(factura.total || 0)
    : (billingStatus?.total_estimado != null
      ? Number(billingStatus.total_estimado)
      : numRutas * Number(config.precio_por_ruta || 0));
  const isConfirmado = factura?.estado === 'confirmado_cliente';
  const isAdmin = rol === 'admin' || rol === 'superadmin';
  const selectedCurrency = (selectedAccount?.moneda || 'COP').toUpperCase();
  const precioRutaCop = Number(config.precio_por_ruta || 40000);
  const convertedUnitPrice =
    selectedCurrency !== 'COP'
      ? convertFromCop(precioRutaCop, selectedCurrency, exchangeRates.rates)
      : null;
  const convertedTotal =
    selectedCurrency !== 'COP'
      ? convertFromCop(total, selectedCurrency, exchangeRates.rates)
      : null;

  const handleCopyAccount = (acc) => {
    if (!acc) return;
    Clipboard.setString(acc);
    Toast.show({
      type: 'success',
      text1: t('billing.account_copied'),
      text2: '',
      position: 'bottom',
    });
  };

  const handleConfirmPayment = async () => {
    if (!factura?.id) {
      appAlert(t('common.error'), 'No pending invoice found.');
      return;
    }
    if (!evidence) {
      appAlert(
        t('billing.voucher_required'),
        t('billing.voucher_required_msg')
      );
      return;
    }
    try {
      setConfirming(true);
      let comprobanteUrl = null;
      try {
        const uploadRes = await uploadEvidence({
          uri: evidence.uri,
          base64: evidence.base64,
          tipoEvidencia: 'comprobante_facturacion',
          tablaRelacionada: 'billing_invoices',
          registroId: factura.id,
          originalName: evidence.fileName || `comprobante_suspension_${factura.id}.jpg`,
          mimeType: evidence.type || 'image/jpeg',
          originalSize: evidence.fileSize || 0,
          compressedSize: evidence.fileSize || 0,
        });
        comprobanteUrl = uploadRes?.filePath || evidence.uri;
      } catch (uploadErr) {
        console.log('Error subiendo evidencia de suspensión a Storage:', uploadErr);
        comprobanteUrl = evidence.uri;
      }

      const cuentaResumen = selectedAccount
        ? `Transferencia a ${selectedAccount.banco} (${selectedAccount.numero_cuenta})`
        : 'Evidencia adjunta';
      await confirmBillingPayment(
        factura.id,
        cuentaResumen,
        comprobanteUrl,
        selectedAccount?.id || null
      );
      appAlert(
        t('billing.voucher_sent'),
        t('billing.voucher_sent_msg')
      );
      setEvidence(null);
      if (refreshBillingStatus) await refreshBillingStatus();
    } catch (e) {
      appAlert(t('common.error'), e.message || 'Error');
    } finally {
      setConfirming(false);
    }
  };

  return (
    <SafeAreaView style={styles.root}>
      <ScrollView contentContainerStyle={styles.container} showsVerticalScrollIndicator={false}>
        {/* Cabecera de Alerta */}
        <View style={styles.header}>
          <View style={styles.iconCircle}>
            <Icon name="lock" size={32} color="#DC2626" />
          </View>
          <Text style={styles.title}>{t('billing.suspended_title')}</Text>
          <Text style={styles.subtitle}>
            {t('billing.suspended_sub')}
          </Text>
        </View>

        {/* Resumen de Deuda */}
        <View style={styles.debtCard}>
          <View style={styles.debtHeader}>
            <Text style={styles.debtLabel}>{t('billing.total_to_pay')}</Text>
            <Text style={styles.debtTotal}>{FormatMoneyDecimales(total, 'COP')}</Text>
          </View>
          <View style={styles.debtDetailRow}>
            <Text style={styles.debtDetailLabel}>{t('billing.active_routes')}</Text>
            <Text style={styles.debtDetailVal}>
              {numRutas === 1
                ? t('billing.vendors_count_one', { count: numRutas })
                : t('billing.vendors_count_many', { count: numRutas })}
            </Text>
          </View>
          <View style={styles.debtDetailRow}>
            <Text style={styles.debtDetailLabel}>{t('billing.cut_date')}</Text>
            <Text style={styles.debtDetailVal}>
              {t('billing.cut_day_notice', { day: diaFacturacion })}
            </Text>
          </View>
        </View>

        {/* Datos Bancarios */}
        <View style={styles.bankCard}>
          <Text style={styles.bankTitle}>{t('billing.account_details')}</Text>
          <Text style={styles.bankSub}>
            {cuentasBancarias.length > 1
              ? 'Selecciona la cuenta a la que deseas transferir:'
              : `${t('billing.bank_account_co')}:`}
          </Text>

          {cuentasBancarias.length > 1 && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 8, paddingBottom: 10 }}
            >
              {cuentasBancarias.map((acc) => {
                const isSelected = selectedAccount?.id === acc.id;
                return (
                  <TouchableOpacity
                    key={acc.id}
                    onPress={() => setSelectedAccountId(acc.id)}
                    activeOpacity={0.75}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 7,
                      borderRadius: 8,
                      borderWidth: 1.5,
                      borderColor: isSelected ? '#EE272D' : '#E4E7EC',
                      backgroundColor: isSelected ? '#FEF2F2' : '#F8F9FA',
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: '700',
                        color: isSelected ? '#EE272D' : '#1E1E1F',
                      }}
                    >
                      {acc.banco}
                    </Text>
                    <Text style={{ fontSize: 10, color: '#667085' }}>
                      {acc.tipo_cuenta} · {(acc.moneda || 'COP').toUpperCase()}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          )}

          {selectedAccount ? (
            <View>
              <View style={styles.accountBox}>
                <View style={{ flex: 1, minWidth: 0, marginRight: 10 }}>
                  <Text style={styles.bankName}>
                    {selectedAccount.banco || '—'} · {selectedAccount.tipo_cuenta || '—'} ({selectedCurrency})
                  </Text>
                  <Text
                    style={styles.accountNum}
                    numberOfLines={1}
                    ellipsizeMode="tail"
                  >
                    {selectedAccount.numero_cuenta || '—'}
                  </Text>
                  <Text style={styles.titularText}>
                    {selectedAccount.titular_cuenta || '—'}{' '}
                    {selectedAccount.nit_titular ? `(${selectedAccount.nit_titular})` : ''}
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.copyBtn}
                  onPress={() => handleCopyAccount(selectedAccount.numero_cuenta)}
                  activeOpacity={0.7}
                >
                  <Icon name="copy" size={13} color="#FFFFFF" style={{ marginRight: 5 }} />
                  <Text style={styles.copyBtnText}>{t('billing.copy')}</Text>
                </TouchableOpacity>
              </View>
              {convertedUnitPrice !== null && (
                <View style={{ marginTop: 8, padding: 8, borderRadius: 8, backgroundColor: '#ECFDF5' }}>
                  <Text style={{ fontSize: 11, color: '#065F46', fontWeight: '700' }}>
                    Precio/ruta: {formatConvertedCurrency(convertedUnitPrice, selectedCurrency)} · Total: {formatConvertedCurrency(convertedTotal, selectedCurrency)}
                  </Text>
                </View>
              )}
            </View>
          ) : null}
        </View>

        {/* Acciones de Pago */}
        {isConfirmado ? (
          <View style={styles.pendingCard}>
            <Icon name="hourglass-half" size={24} color="#D97706" style={{ marginBottom: 6 }} />
            <Text style={styles.pendingTitle}>{t('billing.in_review_title')}</Text>
            <Text style={styles.pendingSub}>
              {t('billing.in_review_sub')}
            </Text>
            {factura?.comprobante_url ? (
              <TouchableOpacity
                style={styles.viewEvidenceBtn}
                onPress={() => setShowEvidenceViewer(true)}
                activeOpacity={0.8}
              >
                <Icon name="file-image-o" size={13} color="#B45309" style={{ marginRight: 6 }} />
                <Text style={styles.viewEvidenceBtnText}>{t('billing.view_sent_evidence')}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : isAdmin ? (
          <View style={styles.actionCard}>
            <Text style={styles.actionTitle}>{t('billing.confirm_title')}</Text>
            <Text style={styles.actionSub}>
              {t('billing.confirm_sub')}
            </Text>

            <BillingEvidencePicker
              evidence={evidence}
              onSelectEvidence={setEvidence}
              onRemoveEvidence={() => setEvidence(null)}
              disabled={confirming}
            />

            <TouchableOpacity
              style={[styles.confirmBtn, (confirming || !evidence) && { opacity: 0.7 }]}
              onPress={handleConfirmPayment}
              disabled={confirming}
              activeOpacity={0.8}
            >
              {confirming ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <>
                  <Icon name="check" size={14} color="#FFFFFF" style={{ marginRight: 6 }} />
                  <Text style={styles.confirmBtnText}>{t('billing.confirm_btn')}</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.vendorNoticeCard}>
            <Icon name="info-circle" size={18} color="#475467" style={{ marginBottom: 4 }} />
            <Text style={styles.vendorNoticeTitle}>Aviso para vendedores</Text>
            <Text style={styles.vendorNoticeSub}>
              Comunícate con el administrador de tu organización para que realice el pago y reactive el acceso a la plataforma.
            </Text>
          </View>
        )}

        {/* Botón de Cerrar Sesión */}
        <TouchableOpacity style={styles.logoutBtn} onPress={signOut} activeOpacity={0.7}>
          <Icon name="sign-out" size={14} color="#667085" style={{ marginRight: 6 }} />
          <Text style={styles.logoutBtnText}>{t('common.logout')}</Text>
        </TouchableOpacity>

        <View style={{ height: 40 }} />
      </ScrollView>

      {/* Modal para ver comprobante reportado */}
      {factura?.comprobante_url && (
        <EvidencePreviewModal
          visible={showEvidenceViewer}
          onClose={() => setShowEvidenceViewer(false)}
          title={t('billing.voucher_sent')}
          filePath={factura.comprobante_url}
          readOnly={true}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#F8F9FA',
  },
  container: {
    padding: 20,
    alignItems: 'center',
  },
  header: {
    alignItems: 'center',
    marginVertical: 16,
  },
  iconCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#FEE2E2',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
    borderWidth: 1.5,
    borderColor: '#FECACA',
  },
  title: {
    fontSize: 22,
    fontWeight: '800',
    color: '#1E1E1F',
    letterSpacing: -0.3,
    marginBottom: 6,
  },
  subtitle: {
    fontSize: 13,
    color: '#667085',
    textAlign: 'center',
    lineHeight: 18,
    paddingHorizontal: 10,
  },
  debtCard: {
    width: '100%',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 16,
    marginBottom: 14,
    borderWidth: 1.5,
    borderColor: '#FCA5A5',
  },
  debtHeader: {
    marginBottom: 10,
  },
  debtLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#DC2626',
    letterSpacing: 0.5,
  },
  debtTotal: {
    fontSize: 26,
    fontWeight: '900',
    color: '#991B1B',
    marginTop: 2,
  },
  debtDetailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  debtDetailLabel: {
    fontSize: 12,
    color: '#667085',
  },
  debtDetailVal: {
    fontSize: 12,
    fontWeight: '600',
    color: '#1D2939',
  },
  bankCard: {
    width: '100%',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 16,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#EAECF0',
  },
  bankTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#1D2939',
  },
  bankSub: {
    fontSize: 12,
    color: '#667085',
    marginBottom: 10,
  },
  accountBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#BBF7D0',
    borderRadius: 10,
    padding: 12,
  },
  bankName: {
    fontSize: 12,
    fontWeight: '700',
    color: '#166534',
  },
  accountNum: {
    fontSize: 18,
    fontWeight: '800',
    color: '#14532D',
    letterSpacing: 0.5,
    marginVertical: 2,
  },
  titularText: {
    fontSize: 11,
    color: '#15803D',
  },
  copyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#16A34A',
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
  },
  copyBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  actionCard: {
    width: '100%',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 16,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#EAECF0',
  },
  actionTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#1D2939',
    marginBottom: 10,
  },
  input: {
    backgroundColor: '#F8F9FA',
    borderWidth: 1,
    borderColor: '#D0D5DD',
    borderRadius: 10,
    paddingHorizontal: 12,
    height: 44,
    fontSize: 13,
    color: '#1D2939',
    marginBottom: 10,
  },
  confirmBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: zendapp.colors.primary,
    borderRadius: 10,
    height: 44,
  },
  confirmBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  pendingCard: {
    width: '100%',
    alignItems: 'center',
    padding: 16,
    backgroundColor: '#FEF3C7',
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: 14,
    marginBottom: 14,
  },
  pendingTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#92400E',
    marginBottom: 4,
  },
  pendingSub: {
    fontSize: 12,
    color: '#78350F',
    textAlign: 'center',
    lineHeight: 17,
  },
  actionSub: {
    fontSize: 12,
    color: '#667085',
    textAlign: 'center',
    lineHeight: 16,
    marginBottom: 8,
  },
  viewEvidenceBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FEF3C7',
    borderWidth: 1,
    borderColor: '#FDE68A',
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 8,
    marginTop: 10,
  },
  viewEvidenceBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#92400E',
  },
  vendorNoticeCard: {
    width: '100%',
    alignItems: 'center',
    padding: 16,
    backgroundColor: '#F3F4F6',
    borderWidth: 1,
    borderColor: '#E5E7EB',
    borderRadius: 14,
    marginBottom: 14,
  },
  vendorNoticeTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#374151',
  },
  vendorNoticeSub: {
    fontSize: 12,
    color: '#6B7280',
    textAlign: 'center',
    lineHeight: 17,
    marginTop: 2,
  },
  logoutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 20,
    marginTop: 10,
  },
  logoutBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#667085',
  },
});
