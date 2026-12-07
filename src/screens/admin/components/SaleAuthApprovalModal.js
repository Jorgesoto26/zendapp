// src/screens/admin/components/SaleAuthApprovalModal.js
import React, { useState } from 'react';
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import Icon from 'react-native-vector-icons/FontAwesome';
import { zendapp } from '../../../theme/zendappTheme';
import { apple } from '../../../theme/appleTheme';
import { formatCurrency } from '../../../utils/currency';
import { appAlert } from '../../../components/AppAlert';
import { respondSaleAuthorization } from '../../../services/notificationService';

export default function SaleAuthApprovalModal({ visible, request, onClose, onResponded }) {
  const [motivo, setMotivo] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (!request) return null;
  const isGasto = request.tipo_operacion === 'gasto';

  const handleRespond = async (aprobado) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const updated = await respondSaleAuthorization(request.id, aprobado, motivo);
      setMotivo('');
      if (onResponded) onResponded(updated, aprobado);
      onClose();
    } catch (err) {
      appAlert('Error', err.message || 'No se pudo enviar la respuesta');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.iconCircle}>
              <Icon name="bell" size={18} color={zendapp.colors.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>
                {isGasto ? 'Autorización de Gasto' : 'Autorización de Venta'}
              </Text>
              <Text style={styles.subtitle}>
                Solicitada por {request.vendedor_nombre || 'Vendedor'}
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn} disabled={submitting}>
              <Icon name="times" size={17} color={apple.colors.secondaryLabel} />
            </TouchableOpacity>
          </View>

          <View style={styles.detailsBox}>
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>
                {isGasto ? 'Valor del gasto' : 'Valor de la venta'}
              </Text>
              <Text style={styles.detailValHighlight}>
                {formatCurrency(request.monto, request.currency_code || 'COP')}
              </Text>
            </View>
            {isGasto ? (
              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Concepto / Descripción</Text>
                <Text style={styles.detailVal} numberOfLines={2}>
                  {request.descripcion || 'Sin descripción'}
                </Text>
              </View>
            ) : (
              <>
                {request.cliente_nombre ? (
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>Cliente</Text>
                    <Text style={styles.detailVal}>{request.cliente_nombre}</Text>
                  </View>
                ) : null}
                <View style={styles.detailRow}>
                  <Text style={styles.detailLabel}>Documento</Text>
                  <Text style={styles.detailVal}>{request.documento}</Text>
                </View>
                <View style={styles.detailRow}>
                  <Text style={styles.detailLabel}>Plazo / Interés</Text>
                  <Text style={styles.detailVal}>
                    {request.num_cuotas} cuotas · {request.interes}%
                  </Text>
                </View>
              </>
            )}
          </View>

          <Text style={styles.motivoLabel}>Motivo (opcional si deniegas)</Text>
          <TextInput
            style={styles.motivoInput}
            value={motivo}
            onChangeText={setMotivo}
            placeholder="Ej. Monto muy alto para cliente nuevo"
            placeholderTextColor="#98A2B3"
            editable={!submitting}
          />

          <View style={styles.actionsRow}>
            <TouchableOpacity
              style={[styles.denyBtn, submitting && { opacity: 0.65 }]}
              onPress={() => handleRespond(false)}
              disabled={submitting}
              activeOpacity={0.7}
            >
              {submitting ? (
                <ActivityIndicator size="small" color="#DC2626" />
              ) : (
                <>
                  <Icon name="times-circle" size={15} color="#DC2626" style={{ marginRight: 6 }} />
                  <Text style={styles.denyBtnText}>Denegar</Text>
                </>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.approveBtn, submitting && { opacity: 0.65 }]}
              onPress={() => handleRespond(true)}
              disabled={submitting}
              activeOpacity={0.7}
            >
              {submitting ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <>
                  <Icon name="check-circle" size={15} color="#FFFFFF" style={{ marginRight: 6 }} />
                  <Text style={styles.approveBtnText}>Autorizar</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(16, 24, 40, 0.58)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 18,
  },
  card: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 18,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 14,
  },
  iconCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#FEF2F2',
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
  detailsBox: {
    backgroundColor: '#F8F9FA',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#EAECF0',
    gap: 7,
    marginBottom: 12,
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  detailLabel: {
    fontSize: 12,
    color: '#667085',
  },
  detailVal: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1D2939',
  },
  detailValHighlight: {
    fontSize: 15,
    fontWeight: '900',
    color: zendapp.colors.primary,
  },
  motivoLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475467',
    marginBottom: 5,
  },
  motivoInput: {
    backgroundColor: '#F8F9FA',
    borderWidth: 1,
    borderColor: '#D0D5DD',
    borderRadius: 10,
    paddingHorizontal: 12,
    height: 40,
    fontSize: 13,
    color: '#101828',
    marginBottom: 14,
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  denyBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FEF2F2',
    borderWidth: 1.5,
    borderColor: '#FECACA',
    borderRadius: 11,
    height: 44,
  },
  denyBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#DC2626',
  },
  approveBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#16A34A',
    borderRadius: 11,
    height: 44,
  },
  approveBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
});
