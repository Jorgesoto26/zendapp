// src/screens/admin/components/OfflineTokenModal.js
import React, { useState, useEffect } from 'react';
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
} from 'react-native';
import Icon from 'react-native-vector-icons/FontAwesome';
import Clipboard from '@react-native-clipboard/clipboard';
import { zendapp } from '../../../theme/zendappTheme';
import { apple } from '../../../theme/appleTheme';
import { formatMoneyInput, parseMoneyToNumeric } from '../../../utils/utilities';
import { getCurrencySymbol, getCurrencyDecimals } from '../../../utils/currency';
import { appAlert } from '../../../components/AppAlert';
import {
  generateOfflineSaleToken,
  parseSaleAuthRequest,
  getCurrentFechaHoraBucket,
} from '../../../services/saleAuthTokenService';

export default function OfflineTokenModal({ visible, onClose, caja }) {
  const [mode, setMode] = useState('paste'); // 'paste' | 'manual'
  const [manualTipo, setManualTipo] = useState('venta'); // 'venta' | 'gasto'
  const [rawJson, setRawJson] = useState('');

  // Campos idénticos a CrearCliente.js / Movements.js para garantizar normalización estricta
  const [documento, setDocumento] = useState('');
  const [descripcionGasto, setDescripcionGasto] = useState('');
  const [valor, setValor] = useState('');
  const [tasaInteres, setTasaInteres] = useState('20');
  const [numCuotas, setNumCuotas] = useState('30');
  const [nonce, setNonce] = useState('1');
  const [hourOffset, setHourOffset] = useState(0); // 0 = hora actual, -1 = hora anterior

  const [generatedToken, setGeneratedToken] = useState('');
  const [copied, setCopied] = useState(false);

  const vendorCurrency = caja?.currency_code || 'COP';
  const vendorId = caja?.usuario_id || '';
  const vendorName = caja?.nombre_usuario || 'Vendedor';

  useEffect(() => {
    if (visible) {
      setMode('paste');
      setManualTipo('venta');
      setRawJson('');
      setDocumento('');
      setDescripcionGasto('');
      setValor('');
      setTasaInteres('20');
      setNumCuotas('30');
      setNonce('1');
      setHourOffset(0);
      setGeneratedToken('');
      setCopied(false);
    }
  }, [visible, caja]);

  const computeBucketWithOffset = (offset) => {
    const d = new Date();
    d.setHours(d.getHours() + offset);
    return getCurrentFechaHoraBucket(d);
  };

  const handleGenerateFromPaste = () => {
    try {
      const parsed = parseSaleAuthRequest(rawJson);
      const targetVendorId = parsed.vendedorId || vendorId;
      if (!targetVendorId) {
        appAlert('Error', 'No se pudo identificar el vendedor para generar el token.');
        return;
      }
      if (vendorId && parsed.vendedorId && parsed.vendedorId.toLowerCase() !== vendorId.toLowerCase()) {
        appAlert(
          'Vendedor no coincide',
          `Los datos pegados pertenecen a otro vendedor diferente a ${vendorName}.`
        );
        return;
      }

      const token = generateOfflineSaleToken({
        tipoOperacion: parsed.tipoOperacion || 'venta',
        vendedorId: targetVendorId,
        documento: parsed.documento,
        descripcion: parsed.descripcion || '',
        monto: parsed.monto,
        interes: parsed.interes,
        numCuotas: parsed.numCuotas,
        currencyCode: vendorCurrency,
        fechaHora: parsed.fechaHora,
        nonce: parsed.nonce,
      });

      setGeneratedToken(token);
      setCopied(false);
    } catch (err) {
      appAlert('Datos inválidos', err.message || 'No se pudieron leer los datos pegados.');
    }
  };

  const handleGenerateManual = () => {
    const numericVal = parseMoneyToNumeric(valor, vendorCurrency);
    if (!numericVal || numericVal <= 0) {
      appAlert('Dato requerido', `Ingresa el valor ${manualTipo === 'gasto' ? 'del gasto' : 'de la venta'}.`);
      return;
    }

    if (manualTipo === 'gasto') {
      const token = generateOfflineSaleToken({
        tipoOperacion: 'gasto',
        vendedorId: vendorId,
        descripcion: descripcionGasto,
        monto: numericVal,
        currencyCode: vendorCurrency,
        fechaHora: computeBucketWithOffset(hourOffset),
        nonce: parseInt(nonce, 10) || 1,
      });
      setGeneratedToken(token);
      setCopied(false);
      return;
    }

    const cleanDoc = documento.trim();
    const cleanCuotas = parseInt(numCuotas, 10);
    const cleanInteres = parseFloat(String(tasaInteres || '0').replace(',', '.'));

    if (!cleanDoc) {
      appAlert('Dato requerido', 'Ingresa el número de documento del cliente.');
      return;
    }
    if (!cleanCuotas || cleanCuotas <= 0) {
      appAlert('Dato requerido', 'Ingresa la cantidad de cuotas.');
      return;
    }
    if (isNaN(cleanInteres) || cleanInteres < 0) {
      appAlert('Dato requerido', 'Ingresa un porcentaje de interés válido.');
      return;
    }

    const token = generateOfflineSaleToken({
      tipoOperacion: 'venta',
      vendedorId: vendorId,
      documento: cleanDoc,
      monto: numericVal,
      interes: cleanInteres,
      numCuotas: cleanCuotas,
      currencyCode: vendorCurrency,
      fechaHora: computeBucketWithOffset(hourOffset),
      nonce: parseInt(nonce, 10) || 1,
    });

    setGeneratedToken(token);
    setCopied(false);
  };

  const handleCopyToken = () => {
    if (!generatedToken) return;
    Clipboard.setString(generatedToken);
    setCopied(true);
    setTimeout(() => setCopied(false), 2200);
  };

  const activeBucket = computeBucketWithOffset(hourOffset);
  const hourLabel = activeBucket.split('-')[3] || '00';

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.overlay}
      >
        <View style={styles.sheet}>
          {/* Header */}
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Generar Token Offline</Text>
              <Text style={styles.subtitle} numberOfLines={1}>
                Vendedor: {vendorName} · {vendorCurrency}
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
              <Icon name="times" size={18} color={apple.colors.secondaryLabel} />
            </TouchableOpacity>
          </View>

          {/* Tabs de Modo */}
          <View style={styles.modeTabs}>
            <TouchableOpacity
              style={[styles.modeTab, mode === 'paste' && styles.modeTabActive]}
              onPress={() => {
                setMode('paste');
                setGeneratedToken('');
              }}
              activeOpacity={0.75}
            >
              <Icon
                name="paste"
                size={13}
                color={mode === 'paste' ? zendapp.colors.primary : '#667085'}
                style={{ marginRight: 6 }}
              />
              <Text style={[styles.modeTabText, mode === 'paste' && styles.modeTabTextActive]}>
                Pegar datos (JSON)
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.modeTab, mode === 'manual' && styles.modeTabActive]}
              onPress={() => {
                setMode('manual');
                setGeneratedToken('');
              }}
              activeOpacity={0.75}
            >
              <Icon
                name="phone"
                size={13}
                color={mode === 'manual' ? zendapp.colors.primary : '#667085'}
                style={{ marginRight: 6 }}
              />
              <Text style={[styles.modeTabText, mode === 'manual' && styles.modeTabTextActive]}>
                Manual (Llamada)
              </Text>
            </TouchableOpacity>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
            {mode === 'paste' ? (
              <View>
                <Text style={styles.label}>Pega el texto/JSON enviado por el vendedor</Text>
                <TextInput
                  style={styles.jsonInput}
                  value={rawJson}
                  onChangeText={(val) => {
                    setRawJson(val);
                    setGeneratedToken('');
                  }}
                  placeholder='{"v":1,"vid":"...","doc":"...","val":500000,"int":20,"cuo":30,"fh":"...","n":1}'
                  placeholderTextColor="#98A2B3"
                  multiline
                  numberOfLines={4}
                  autoCapitalize="none"
                  autoCorrect={false}
                />

                <TouchableOpacity
                  style={[styles.generateBtn, !rawJson.trim() && { opacity: 0.55 }]}
                  onPress={handleGenerateFromPaste}
                  disabled={!rawJson.trim()}
                  activeOpacity={0.65}
                >
                  <Icon name="key" size={14} color="#FFFFFF" style={{ marginRight: 7 }} />
                  <Text style={styles.generateBtnText}>Generar Token</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View>
                <Text style={styles.label}>Tipo de operación</Text>
                <View style={styles.pillsRow}>
                  <TouchableOpacity
                    style={[styles.pill, manualTipo === 'venta' && styles.pillActive]}
                    onPress={() => {
                      setManualTipo('venta');
                      setGeneratedToken('');
                    }}
                  >
                    <Text style={[styles.pillText, manualTipo === 'venta' && styles.pillTextActive]}>
                      Venta / Renovación
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.pill, manualTipo === 'gasto' && styles.pillActive]}
                    onPress={() => {
                      setManualTipo('gasto');
                      setGeneratedToken('');
                    }}
                  >
                    <Text style={[styles.pillText, manualTipo === 'gasto' && styles.pillTextActive]}>
                      Gasto
                    </Text>
                  </TouchableOpacity>
                </View>

                {manualTipo === 'gasto' ? (
                  <>
                    <Text style={styles.label}>Concepto / Descripción del gasto</Text>
                    <TextInput
                      style={styles.input}
                      value={descripcionGasto}
                      onChangeText={(val) => {
                        setDescripcionGasto(val);
                        setGeneratedToken('');
                      }}
                      placeholder="Ej. Gasolina / Viáticos"
                      placeholderTextColor="#98A2B3"
                    />
                  </>
                ) : (
                  <View>
                    <Text style={styles.label}>Documento del cliente *</Text>
                    <TextInput
                      style={styles.input}
                      value={documento}
                      onChangeText={(val) => {
                        setDocumento(val.replace(/[^0-9]/g, '').slice(0, 12));
                        setGeneratedToken('');
                      }}
                      placeholder="CC / NIT"
                      placeholderTextColor="#98A2B3"
                      keyboardType="numeric"
                      maxLength={12}
                    />
                  </View>
                )}

                <Text style={styles.label}>
                  {manualTipo === 'gasto' ? `Valor del gasto (${vendorCurrency}) *` : `Valor de la venta (${vendorCurrency}) *`}
                </Text>
                <TextInput
                  style={styles.input}
                  value={valor}
                  onChangeText={(val) => {
                    setValor(formatMoneyInput(val, vendorCurrency));
                    setGeneratedToken('');
                  }}
                  onBlur={() => {
                    if (valor) {
                      setValor(formatMoneyInput(valor, vendorCurrency, { forceDecimals: true }));
                    }
                  }}
                  placeholder={`${getCurrencySymbol(vendorCurrency)} ${getCurrencyDecimals(vendorCurrency) > 0 ? '0.00' : '0'}`}
                  placeholderTextColor="#98A2B3"
                  keyboardType="numeric"
                />

                {manualTipo === 'venta' ? (
                  <View style={styles.rowTwo}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.label}>Interés (%) *</Text>
                      <TextInput
                        style={styles.input}
                        value={tasaInteres}
                        onChangeText={(val) => {
                          setTasaInteres(val.replace(/[^0-9.,]/g, ''));
                          setGeneratedToken('');
                        }}
                        placeholder="20"
                        placeholderTextColor="#98A2B3"
                        keyboardType="decimal-pad"
                      />
                    </View>

                    <View style={{ flex: 1 }}>
                      <Text style={styles.label}>Cuotas *</Text>
                      <TextInput
                        style={styles.input}
                        value={numCuotas}
                        onChangeText={(val) => {
                          setNumCuotas(val.replace(/[^0-9]/g, '').slice(0, 2));
                          setGeneratedToken('');
                        }}
                        placeholder="30"
                        placeholderTextColor="#98A2B3"
                        keyboardType="numeric"
                        maxLength={2}
                      />
                    </View>
                  </View>
                ) : null}

                <View style={styles.rowTwo}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.label}>Solicitud / Intento #</Text>
                    <View style={styles.pillsRow}>
                      {['1', '2', '3', '4'].map((nVal) => (
                        <TouchableOpacity
                          key={nVal}
                          style={[styles.pill, nonce === nVal && styles.pillActive]}
                          onPress={() => {
                            setNonce(nVal);
                            setGeneratedToken('');
                          }}
                        >
                          <Text style={[styles.pillText, nonce === nVal && styles.pillTextActive]}>
                            #{nVal}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  </View>

                  <View style={{ flex: 1 }}>
                    <Text style={styles.label}>Hora ref ({hourLabel}:00)</Text>
                    <View style={styles.pillsRow}>
                      <TouchableOpacity
                        style={[styles.pill, hourOffset === 0 && styles.pillActive]}
                        onPress={() => {
                          setHourOffset(0);
                          setGeneratedToken('');
                        }}
                      >
                        <Text style={[styles.pillText, hourOffset === 0 && styles.pillTextActive]}>
                          Actual
                        </Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.pill, hourOffset === -1 && styles.pillActive]}
                        onPress={() => {
                          setHourOffset(-1);
                          setGeneratedToken('');
                        }}
                      >
                        <Text style={[styles.pillText, hourOffset === -1 && styles.pillTextActive]}>
                          -1h
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                </View>

                <TouchableOpacity
                  style={styles.generateBtn}
                  onPress={handleGenerateManual}
                  activeOpacity={0.65}
                >
                  <Icon name="key" size={14} color="#FFFFFF" style={{ marginRight: 7 }} />
                  <Text style={styles.generateBtnText}>Generar Token</Text>
                </TouchableOpacity>
              </View>
            )}

            {/* Resultado del Token */}
            {generatedToken ? (
              <View style={styles.resultBox}>
                <Text style={styles.resultLabel}>TOKEN DE AUTORIZACIÓN (8 DÍGITOS)</Text>
                <Text style={styles.resultToken}>{generatedToken}</Text>

                <TouchableOpacity
                  style={[styles.copyBtn, copied && styles.copyBtnSuccess]}
                  onPress={handleCopyToken}
                  activeOpacity={0.55}
                >
                  <Icon
                    name={copied ? 'check' : 'copy'}
                    size={14}
                    color="#FFFFFF"
                    style={{ marginRight: 6 }}
                  />
                  <Text style={styles.copyBtnText}>
                    {copied ? '¡Token copiado!' : 'Copiar Token'}
                  </Text>
                </TouchableOpacity>
              </View>
            ) : null}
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
    maxHeight: '88%',
    paddingBottom: 20,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderColor: '#EAECF0',
  },
  title: {
    fontSize: 17,
    fontWeight: '800',
    color: '#101828',
  },
  subtitle: {
    fontSize: 12,
    color: '#667085',
    marginTop: 2,
  },
  closeBtn: {
    padding: 6,
  },
  modeTabs: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 18,
    paddingTop: 12,
  },
  modeTab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#D0D5DD',
    backgroundColor: '#F9FAFB',
  },
  modeTabActive: {
    borderColor: zendapp.colors.primary,
    backgroundColor: '#FEF2F2',
  },
  modeTabText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475467',
  },
  modeTabTextActive: {
    color: zendapp.colors.primary,
    fontWeight: '700',
  },
  content: {
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 16,
  },
  label: {
    fontSize: 12,
    fontWeight: '700',
    color: '#344054',
    marginBottom: 5,
    marginTop: 8,
  },
  input: {
    backgroundColor: '#F8F9FA',
    borderWidth: 1,
    borderColor: '#D0D5DD',
    borderRadius: 10,
    paddingHorizontal: 12,
    height: 42,
    fontSize: 14,
    color: '#101828',
  },
  jsonInput: {
    backgroundColor: '#F8F9FA',
    borderWidth: 1,
    borderColor: '#D0D5DD',
    borderRadius: 10,
    padding: 12,
    minHeight: 96,
    fontSize: 12,
    color: '#101828',
    textAlignVertical: 'top',
  },
  rowTwo: {
    flexDirection: 'row',
    gap: 10,
  },
  pillsRow: {
    flexDirection: 'row',
    gap: 6,
    marginTop: 2,
  },
  pill: {
    flex: 1,
    height: 36,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#D0D5DD',
    backgroundColor: '#F9FAFB',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillActive: {
    borderColor: zendapp.colors.primary,
    backgroundColor: '#FEF2F2',
  },
  pillText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475467',
  },
  pillTextActive: {
    color: zendapp.colors.primary,
  },
  generateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: zendapp.colors.primary,
    borderRadius: 10,
    height: 44,
    marginTop: 14,
  },
  generateBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  resultBox: {
    marginTop: 16,
    backgroundColor: '#FEF2F2',
    borderWidth: 1.5,
    borderColor: '#FECACA',
    borderRadius: 14,
    padding: 14,
    alignItems: 'center',
  },
  resultLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: zendapp.colors.primary,
    letterSpacing: 0.7,
  },
  resultToken: {
    fontSize: 28,
    fontWeight: '900',
    color: '#101828',
    letterSpacing: 5,
    marginVertical: 8,
  },
  copyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: zendapp.colors.primary,
    borderRadius: 10,
    paddingHorizontal: 18,
    height: 40,
    width: '100%',
  },
  copyBtnSuccess: {
    backgroundColor: '#16A34A',
  },
  copyBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#FFFFFF',
  },
});
