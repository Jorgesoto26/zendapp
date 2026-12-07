// src/screens/admin/components/GeneratedPinModal.js
import React, { useState, useEffect, useRef } from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
} from 'react-native';
import Icon from 'react-native-vector-icons/FontAwesome';
import Clipboard from '@react-native-clipboard/clipboard';
import Toast from 'react-native-toast-message';
import { zendapp } from '../../../theme/zendappTheme';
import { apple } from '../../../theme/appleTheme';

export default function GeneratedPinModal({
  visible,
  onClose,
  title = 'PIN generado',
  subtitle = 'Comparte este PIN con el usuario para que pueda iniciar sesión.',
  email = '',
  pin = '',
}) {
  const [copiedType, setCopiedType] = useState(null); // 'pin' | 'all' | null
  const timerRef = useRef(null);

  useEffect(() => {
    if (!visible) {
      setCopiedType(null);
      if (timerRef.current) clearTimeout(timerRef.current);
    }
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [visible]);

  const showCopiedFeedback = (type) => {
    setCopiedType(type);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopiedType(null), 2200);
  };

  const handleCopyPin = () => {
    if (!pin) return;
    Clipboard.setString(String(pin));
    showCopiedFeedback('pin');
    Toast.show({
      type: 'success',
      text1: 'PIN copiado',
      text2: `PIN ${pin} copiado al portapapeles`,
      position: 'bottom',
    });
  };

  const handleCopyCredentials = () => {
    if (!pin) return;
    const text = email ? `Usuario: ${email}\nPIN: ${pin}` : `PIN: ${pin}`;
    Clipboard.setString(text);
    showCopiedFeedback('all');
    Toast.show({
      type: 'success',
      text1: 'Datos copiados',
      text2: 'Usuario y PIN listos para compartir',
      position: 'bottom',
    });
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.card}>
          <View style={styles.iconCircle}>
            <Icon name="key" size={22} color={zendapp.colors.primary} />
          </View>

          <Text style={styles.title}>{title}</Text>
          <Text style={styles.subtitle}>{subtitle}</Text>

          {email ? (
            <View style={styles.emailBox}>
              <Text style={styles.emailLabel}>USUARIO / CORREO</Text>
              <Text style={styles.emailValue} numberOfLines={1}>
                {email}
              </Text>
            </View>
          ) : null}

          <View style={styles.pinBox}>
            <Text style={styles.pinLabel}>PIN DE ACCESO</Text>
            <Text style={styles.pinValue}>{pin}</Text>
          </View>

          {copiedType ? (
            <View style={styles.copiedBanner}>
              <Icon name="check-circle" size={14} color="#16A34A" style={{ marginRight: 6 }} />
              <Text style={styles.copiedBannerText}>
                {copiedType === 'all'
                  ? 'Usuario y PIN copiados al portapapeles'
                  : `PIN ${pin} copiado al portapapeles`}
              </Text>
            </View>
          ) : null}

          <View style={styles.actionsRow}>
            <TouchableOpacity
              style={[styles.copyPinBtn, copiedType === 'pin' && styles.copiedBtnSuccess]}
              onPress={handleCopyPin}
              activeOpacity={0.5}
            >
              <Icon
                name={copiedType === 'pin' ? 'check' : 'copy'}
                size={14}
                color="#FFFFFF"
                style={{ marginRight: 6 }}
              />
              <Text style={styles.copyPinBtnText}>
                {copiedType === 'pin' ? '¡Copiado!' : 'Copiar PIN'}
              </Text>
            </TouchableOpacity>

            {email ? (
              <TouchableOpacity
                style={[styles.copyAllBtn, copiedType === 'all' && styles.copyAllBtnSuccess]}
                onPress={handleCopyCredentials}
                activeOpacity={0.5}
              >
                <Icon
                  name={copiedType === 'all' ? 'check' : 'share-alt'}
                  size={14}
                  color={copiedType === 'all' ? '#16A34A' : zendapp.colors.primary}
                  style={{ marginRight: 6 }}
                />
                <Text
                  style={[
                    styles.copyAllBtnText,
                    copiedType === 'all' && { color: '#16A34A' },
                  ]}
                >
                  {copiedType === 'all' ? '¡Copiado!' : 'Copiar todo'}
                </Text>
              </TouchableOpacity>
            ) : null}
          </View>

          <TouchableOpacity style={styles.doneBtn} onPress={onClose} activeOpacity={0.55}>
            <Text style={styles.doneBtnText}>Listo</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(16, 24, 40, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 20,
    alignItems: 'center',
  },
  iconCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#FEF2F2',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  title: {
    fontSize: 17,
    fontWeight: '800',
    color: '#101828',
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 12,
    color: '#667085',
    textAlign: 'center',
    marginTop: 4,
    marginBottom: 14,
    lineHeight: 17,
  },
  emailBox: {
    width: '100%',
    backgroundColor: '#F8F9FA',
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: '#EAECF0',
    marginBottom: 10,
  },
  emailLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: '#667085',
    letterSpacing: 0.5,
  },
  emailValue: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1D2939',
    marginTop: 2,
  },
  pinBox: {
    width: '100%',
    backgroundColor: '#FEF2F2',
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderWidth: 1.5,
    borderColor: '#FECACA',
    alignItems: 'center',
    marginBottom: 12,
  },
  pinLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: zendapp.colors.primary,
    letterSpacing: 0.8,
  },
  pinValue: {
    fontSize: 30,
    fontWeight: '900',
    color: '#101828',
    letterSpacing: 6,
    marginTop: 4,
  },
  copiedBanner: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
    borderRadius: 8,
    paddingVertical: 7,
    paddingHorizontal: 10,
    marginBottom: 12,
  },
  copiedBannerText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#15803D',
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 8,
    width: '100%',
    marginBottom: 10,
  },
  copyPinBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: zendapp.colors.primary,
    borderRadius: 10,
    height: 42,
  },
  copiedBtnSuccess: {
    backgroundColor: '#16A34A',
  },
  copyPinBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  copyAllBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 10,
    height: 42,
  },
  copyAllBtnSuccess: {
    backgroundColor: '#ECFDF5',
    borderColor: '#A7F3D0',
  },
  copyAllBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: zendapp.colors.primary,
  },
  doneBtn: {
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    height: 40,
    borderRadius: 10,
    backgroundColor: '#F2F4F7',
  },
  doneBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: apple.colors.label,
  },
});
