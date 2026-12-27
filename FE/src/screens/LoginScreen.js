import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  Platform,
  useWindowDimensions,
  Image,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Config from '../constants/config';
import { post, setAuthToken, get, getToken } from '../services/api.service';
import { isRateLimitError } from '../utils/apiErrors';
import { signInWithGoogleWeb } from '../firebase';
import styles from './LoginScreen.styles';
import { Eye, EyeOff, Check, X, CheckCircle2, AlertCircle, Info } from 'lucide-react';
import { useDialogKeys } from '../utils/useDialogKeys';
import ForgotPasswordModal from '../components/ForgotPasswordModal';
import safeStorage from '../utils/safeStorage';
import { performLogout } from '../utils/logout';
import { defaultRouteForRole } from '../utils/navigationRef';

const LoginScreen = ({ navigation, route }) => {
  const { width } = useWindowDimensions();
  const isDesktop = width > 768;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Phone Login OTP states
  const [loginMethod, setLoginMethod] = useState('password'); // 'password' or 'otp'
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState('');

  // Role, Focus, Inline error, and 2FA states
  const [loginRole, setLoginRole] = useState('patient'); // 'patient' or 'staff'
  const [focusedInput, setFocusedInput] = useState(null);
  const [emailError, setEmailError] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [twoFactorError, setTwoFactorError] = useState('');
  const [showTwoFactor, setShowTwoFactor] = useState(false);
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [twoFactorEmail, setTwoFactorEmail] = useState('');
  const [pending2FAToken, setPending2FAToken] = useState('');
  const [resendingOtp, setResendingOtp] = useState(false);
  // Luồng kích hoạt OTP email cho tài khoản bệnh nhân mới (NODE_ENV=production)
  const [showActivationOtp, setShowActivationOtp] = useState(false);
  const [activationEmail, setActivationEmail] = useState('');
  const [activationCode, setActivationCode] = useState('');
  const [activationError, setActivationError] = useState('');
  const [resendingActivation, setResendingActivation] = useState(false);
  // [FIX] OTP debug (ENABLE_DEBUG_OTP=true) hiển thị INLINE trong form 2FA,
  // không dùng modal chặn khiến nút "Xác nhận" không bấm được trên web.
  const [debugOtp, setDebugOtp] = useState('');
  const [rememberMe, setRememberMe] = useState(false);

  // Forgot password modal state
  const [showForgotModal, setShowForgotModal] = useState(false);

  useEffect(() => {
    let active = true;
    const loadRememberedEmail = async () => {
      try {
        const saved = await safeStorage.getItemAsync('remembered_login_email');
        if (active && saved) {
          setEmail((prev) => prev || saved);
          setRememberMe(true);
        }
      } catch (_) {}
    };
    loadRememberedEmail();
    return () => { active = false; };
  }, []);

  const persistRememberedEmail = async (targetEmail) => {
    try {
      const normalized = String(targetEmail || '').trim();
      if (rememberMe && normalized) {
        await safeStorage.setItemAsync('remembered_login_email', normalized);
      } else if (!rememberMe) {
        await safeStorage.removeItemAsync('remembered_login_email');
      }
    } catch (_) {}
  };

  // Custom Alert state
  const [customAlert, setCustomAlert] = useState({
    visible: false,
    type: 'success', // 'success' | 'error' | 'info'
    title: '',
    message: '',
    onClose: null,
  });
  // Đóng hộp thông báo (nút "Tiếp tục", phím Enter hoặc Esc)
  const closeCustomAlert = () => {
    setCustomAlert(prev => ({ ...prev, visible: false }));
    if (customAlert.onClose) {
      customAlert.onClose();
    }
  };
  useDialogKeys(customAlert.visible, { onEnter: closeCustomAlert, onEscape: closeCustomAlert });

  const [checkingAuth, setCheckingAuth] = useState(true);

  useEffect(() => {
    const checkAuth = async () => {
      try {
        const token = await getToken();
        if (!token) return;
        const data = await get('/auth/me');
        if (data && data.user) {
          const destination = defaultRouteForRole(data.user.role);
          navigation.reset({
            index: 0,
            routes: [{ name: destination }],
          });
          return;
        }
      } catch (err) {
        console.log('Login auto-login check failed or no token:', err.message);
        if (!isRateLimitError(err)) {
          await performLogout().catch(() => {});
        }
      } finally {
        setCheckingAuth(false);
      }
    };
    checkAuth();
  }, []);

  useEffect(() => {
    if (route?.params?.requiresVerification) {
      setShowTwoFactor(false);
      setShowActivationOtp(true);
      if (route.params.activationEmail) {
        const cleanEmail = String(route.params.activationEmail).trim();
        setActivationEmail(cleanEmail);
        setEmail(cleanEmail);
      }
      setActivationCode('');
      setActivationError('');
      setDebugOtp(route.params.debugOtp || '');
    }
  }, [route?.params?.requiresVerification, route?.params?.activationEmail, route?.params?.debugOtp]);

  if (checkingAuth) {
    return (
      <SafeAreaView style={[styles.container, { justifyContent: 'center', alignItems: 'center', flex: 1 }]}>
        <ActivityIndicator size="large" color="#15803D" />
      </SafeAreaView>
    );
  }

  const showAlert = (type, title, message, onClose = null) => {
    setCustomAlert({
      visible: true,
      type,
      title,
      message,
      onClose,
    });
  };

  const handleSendOtp = async () => {
    if (!email) {
      showAlert('info', 'Thông báo', 'Vui lòng nhập số điện thoại để nhận mã OTP.');
      return;
    }
    const phoneRegex = /^[0-9]{10}$/;
    if (!phoneRegex.test(email.trim())) {
      showAlert('error', 'Lỗi', 'Số điện thoại đăng nhập bằng OTP phải chứa đúng 10 chữ số.');
      return;
    }

    setLoading(true);
    try {
      const data = await post('/auth/phone-login-request', { phone: email.trim() });
      setOtpSent(true);
      showAlert('success', 'Gửi mã thành công', data.message || 'Mã OTP đăng nhập đã được gửi.');
    } catch (error) {
      console.error('Send login OTP error:', error);
      showAlert('error', 'Lỗi gửi mã OTP', error.message || 'Số điện thoại này chưa được đăng ký hoặc không thể gửi OTP.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyLoginOtp = async () => {
    if (!email || !otpCode) {
      showAlert('info', 'Thông báo', 'Vui lòng nhập đầy đủ số điện thoại và mã OTP.');
      return;
    }
    setLoading(true);
    try {
      const data = await post('/auth/phone-login-verify', { phone: email.trim(), otp: otpCode.trim() });
      await setAuthToken(data.accessToken, data.refreshToken);
      await persistRememberedEmail(data.user?.email || email);
      showAlert('success', 'Đăng nhập thành công', 'Chào mừng bạn quay trở lại với NeuroScan AI!', () => {
        navigation.reset({
          index: 0,
          routes: [{ name: 'Home' }],
        });
      });
    } catch (error) {
      console.error('Verify login OTP error:', error);
      showAlert('error', 'Đăng nhập thất bại', error.message || 'Mã OTP không chính xác hoặc đã hết hạn.');
    } finally {
      setLoading(false);
    }
  };

  const handleLogin = async () => {
    setEmailError('');
    setPasswordError('');

    if (loginMethod === 'otp') {
      if (!email) {
        setEmailError('Vui lòng nhập số điện thoại để nhận mã OTP.');
        return;
      }
      const phoneRegex = /^[0-9]{10}$/;
      if (!phoneRegex.test(email.trim())) {
        setEmailError('Số điện thoại đăng nhập bằng OTP phải chứa đúng 10 chữ số.');
        return;
      }

      if (!otpSent) {
        await handleSendOtp();
      } else {
        if (!otpCode) {
          setPasswordError('Vui lòng nhập mã OTP.');
          return;
        }
        await handleVerifyLoginOtp();
      }
      return;
    }

    if (!email) {
      if (loginRole === 'patient') {
        setEmailError('Vui lòng nhập Số điện thoại hoặc Email.');
      } else {
        setEmailError('Vui lòng nhập Mã nhân sự hoặc Email nội bộ.');
      }
      return;
    }
    if (!password) {
      setPasswordError('Vui lòng nhập mật khẩu.');
      return;
    }

    setLoading(true);
    try {
      const data = await post('/auth/login', { email, password, roleType: loginRole });

      // Bệnh nhân chưa kích hoạt OTP qua email → mở form nhập OTP kích hoạt ngay trên LoginScreen
      if (data.requiresVerification) {
        setActivationEmail((data.user?.email || email).trim());
        setActivationCode('');
        setActivationError('');
        setShowActivationOtp(true);
        setDebugOtp(data.debugOtp || '');
        return;
      }

      // Nhân viên chưa kích hoạt → bắt buộc đặt mật khẩu mới
      if (data.requiresActivation) {
        await setAuthToken(data.accessToken, data.refreshToken);
        await persistRememberedEmail(data.user?.email || email);
        navigation.replace('ActivateAccount', { user: data.user, accessToken: data.accessToken });
        return;
      }

      // [2FA] Xác thực 2 lớp bắt buộc với MỌI tài khoản (bệnh nhân + nhân viên).
      // Server KHÔNG trả token ở bước này — token chỉ được cấp sau khi nhập
      // đúng mã OTP qua /auth/verify-2fa (kiểm định phía server).
      if (data.requires2FA) {
        setTwoFactorEmail((data.twoFactorEmail || email).trim());
        setPending2FAToken(data.pending2FAToken || '');
        setTwoFactorCode('');
        setTwoFactorError('');
        setShowTwoFactor(true);
        // [FIX] form 2FA đã tự mô tả "mã đã được gửi tới email" — bỏ modal chặn,
        // OTP debug (nếu có) hiển thị inline ngay trong form.
        setDebugOtp(data.otp2FA || '');
        return;
      }

      // Phân tách nghiêm ngặt vai trò (Client-side defense) — đặt SAU các bước
      // chờ OTP vì response requires2FA / requiresVerification KHÔNG kèm user;
      // tới đây thì response chắc chắn đã có user (đăng nhập hoàn tất).
      const isStaffUser = data.user && data.user.role !== 'patient';
      if (loginRole === 'patient' && isStaffUser) {
        showAlert(
          'error',
          'Sai phân hệ đăng nhập',
          'Tài khoản của bạn thuộc phân hệ Bác sĩ / Nhân viên y tế. Vui lòng chuyển sang tab "Bác sĩ / Nhân viên" để đăng nhập.'
        );
        return;
      }
      if (loginRole === 'staff' && !isStaffUser) {
        showAlert(
          'error',
          'Sai phân hệ đăng nhập',
          'Tài khoản của bạn thuộc phân hệ Bệnh nhân. Vui lòng chuyển sang tab "Dành cho Bệnh nhân" để đăng nhập.'
        );
        return;
      }

      // Trường hợp còn lại (vd: bệnh nhân vừa kích hoạt tài khoản bằng OTP
      // ngay ở bước đăng nhập) — server xác nhận email nên cấp token luôn.
      await setAuthToken(data.accessToken, data.refreshToken);
      await persistRememberedEmail(data.user?.email || email);
      const destination = defaultRouteForRole(data.user?.role);
      showAlert('success', 'Đăng nhập thành công', 'Chào mừng bạn quay trở lại với NeuroScan AI!', () => {
        navigation.reset({
          index: 0,
          routes: [{ name: destination }],
        });
      });
    } catch (error) {
      console.error('Login error:', error);
      const errMsg = error.message || 'Không thể kết nối đến máy chủ.';
      if (errMsg.toLowerCase().includes('không chính xác') || errMsg.toLowerCase().includes('không tồn tại')) {
        setPasswordError('Thông tin đăng nhập chưa chính xác, bạn vui lòng kiểm tra lại nhé.');
      } else {
        showAlert('error', 'Đăng nhập thất bại', errMsg);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleVerify2Factor = async () => {
    setTwoFactorError('');
    if (!twoFactorCode) {
      setTwoFactorError('Vui lòng nhập mã xác thực OTP.');
      return;
    }
    if (twoFactorCode.length !== 6) {
      setTwoFactorError('Mã OTP không hợp lệ. Vui lòng nhập đúng 6 chữ số.');
      return;
    }

    setLoading(true);
    try {
      // Xác thực OTP phía SERVER — token chỉ được cấp khi mã đúng
      const data = await post('/auth/verify-2fa', {
        email: twoFactorEmail,
        otp: twoFactorCode.trim(),
        roleType: loginRole,
        pending2FAToken,
      });

      // [Tách luồng] Kiểm tra phân hệ đúng theo tab đang chọn và hủy cookie phiên nếu lệch
      const verifiedRole = data.user ? data.user.role : null;
      if (loginRole === 'patient' && verifiedRole && verifiedRole !== 'patient') {
        await performLogout();
        showAlert(
          'error',
          'Sai phân hệ đăng nhập',
          'Tài khoản của bạn thuộc phân hệ Bác sĩ / Nhân viên y tế. Vui lòng chuyển sang tab "Bác sĩ / Nhân viên" để đăng nhập.',
          () => {
            setShowTwoFactor(false);
            setTwoFactorCode('');
            setTwoFactorEmail('');
            setPending2FAToken('');
          }
        );
        return;
      }
      if (loginRole === 'staff' && verifiedRole === 'patient') {
        await performLogout();
        showAlert(
          'error',
          'Sai phân hệ đăng nhập',
          'Tài khoản của bạn thuộc phân hệ Bệnh nhân. Vui lòng chuyển sang tab "Dành cho Bệnh nhân" để đăng nhập.',
          () => {
            setShowTwoFactor(false);
            setTwoFactorCode('');
            setTwoFactorEmail('');
            setPending2FAToken('');
          }
        );
        return;
      }

      await setAuthToken(data.accessToken, data.refreshToken);
      await persistRememberedEmail(data.user?.email || twoFactorEmail || email);
      const destination = defaultRouteForRole(data.user?.role);

      showAlert('success', 'Đăng nhập thành công', 'Xác thực 2 lớp thành công!', () => {
        setShowTwoFactor(false);
        setTwoFactorCode('');
        setTwoFactorEmail('');
        setPending2FAToken('');
        navigation.reset({
          index: 0,
          routes: [{ name: destination }],
        });
      });
    } catch (error) {
      setTwoFactorError(error.message || 'Xác thực 2 lớp thất bại. Vui lòng kiểm tra lại.');
    } finally {
      setLoading(false);
    }
  };

  // Gửi lại mã OTP xác thực 2 lớp (mã cũ bị vô hiệu hoá, mã mới hiệu lực 5 phút)
  const handleResend2FA = async () => {
    setTwoFactorError('');
    setResendingOtp(true);
    try {
      const data = await post('/auth/resend-2fa', { email: twoFactorEmail, pending2FAToken });
      if (data.pending2FAToken) setPending2FAToken(data.pending2FAToken);
      // [FIX] OTP debug hiển thị inline (mã mới) thay vì modal chặn form
      if (data.otp2FA) {
        setDebugOtp(data.otp2FA);
      } else {
        showAlert(
          'info',
          'Đã gửi lại mã',
          (data.message || 'Mã OTP mới đã được gửi tới email của bạn.')
        );
      }
    } catch (error) {
      setTwoFactorError(error.message || 'Không thể gửi lại mã. Vui lòng thử lại sau.');
    } finally {
      setResendingOtp(false);
    }
  };

  const handleGoogleLogin = async () => {
    setLoading(true);
    try {
      let idToken = null;

      if (Platform.OS === 'web') {
        try {
          idToken = await signInWithGoogleWeb();
          if (!idToken) {
            showAlert('info', 'Thông báo', 'Đăng nhập Google bị hủy.');
            setLoading(false);
            return;
          }
        } catch (firebaseErr) {
          console.error('Firebase sign in popup error:', firebaseErr);
          showAlert('error', 'Lỗi đăng nhập', 'Không thể mở popup hoặc quá trình đăng nhập Google bị gián đoạn.');
          setLoading(false);
          return;
        }
      } else {
        showAlert('info', 'Thông báo', 'Đăng nhập Google hiện tại chỉ hỗ trợ trên nền tảng Web.');
        setLoading(false);
        return;
      }

      const data = await post('/auth/sso/google', { idToken });

      // [2FA] SSO Google giờ cũng yêu cầu OTP email — response KHÔNG có token/user.
      if (data.requires2FA) {
        setTwoFactorEmail((data.twoFactorEmail || '').trim());
        setPending2FAToken(data.pending2FAToken || '');
        setTwoFactorCode('');
        setTwoFactorError('');
        setShowTwoFactor(true);
        // [FIX] bỏ modal chặn — OTP debug hiển thị inline trong form 2FA
        setDebugOtp(data.otp2FA || '');
        return;
      }

      // Phân tách nghiêm ngặt vai trò cho Google SSO
      const isStaffUser = data.user && data.user.role !== 'patient';
      if (loginRole === 'patient' && isStaffUser) {
        showAlert(
          'error',
          'Sai phân hệ đăng nhập',
          'Tài khoản Google này thuộc về Bác sĩ / Nhân viên y tế. Vui lòng chuyển sang tab "Bác sĩ / Nhân viên" để đăng nhập.'
        );
        return;
      }
      if (loginRole === 'staff' && !isStaffUser) {
        showAlert(
          'error',
          'Sai phân hệ đăng nhập',
          'Tài khoản Google này thuộc về Bệnh nhân. Vui lòng chuyển sang tab "Dành cho Bệnh nhân" để đăng nhập.'
        );
        return;
      }

      await setAuthToken(data.accessToken, data.refreshToken);
      await persistRememberedEmail(data.user?.email || email);
      const destination = defaultRouteForRole(data.user?.role);
      showAlert('success', 'Đăng nhập thành công', 'Đăng nhập bằng tài khoản Google thành công.', () => {
        navigation.reset({
          index: 0,
          routes: [{ name: destination }],
        });
      });
    } catch (error) {
      console.error('Google SSO error:', error);
      const errMsg = error.message || 'Đăng nhập Google thất bại.';
      showAlert('error', 'Đăng nhập thất bại', errMsg);
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyActivation = async () => {
    setActivationError('');
    if (!activationCode || activationCode.trim().length !== 6) {
      setActivationError('Mã OTP không hợp lệ. Vui lòng nhập đúng 6 chữ số.');
      return;
    }
    setLoading(true);
    try {
      const data = await post('/auth/verify-activation', {
        email: activationEmail,
        otp: activationCode.trim(),
      });
      const verifiedEmail = activationEmail;
      showAlert(
        'success',
        'Kích hoạt thành công',
        data.message || 'Tài khoản bệnh nhân đã được kích hoạt! Vui lòng nhấn Đăng nhập để tiếp tục.',
        () => {
          setShowActivationOtp(false);
          setActivationCode('');
          setDebugOtp('');
          if (verifiedEmail) setEmail(verifiedEmail);
        }
      );
    } catch (error) {
      setActivationError(error.message || 'Xác thực kích hoạt thất bại. Vui lòng kiểm tra lại.');
    } finally {
      setLoading(false);
    }
  };

  const handleResendActivation = async () => {
    setActivationError('');
    setResendingActivation(true);
    try {
      const data = await post('/auth/resend-activation', { email: activationEmail });
      if (data.debugOtp) {
        setDebugOtp(data.debugOtp);
      } else {
        showAlert('info', 'Đã gửi lại mã', data.message || 'Mã OTP kích hoạt mới đã được gửi tới email của bạn.');
      }
    } catch (error) {
      setActivationError(error.message || 'Không thể gửi lại mã kích hoạt. Vui lòng thử lại.');
    } finally {
      setResendingActivation(false);
    }
  };

  const renderActivationOtpForm = (desktop = false) => (
    <View style={desktop ? styles.desktopForm : styles.form}>
      <View style={desktop ? styles.desktopTitleContainer : undefined}>
        <Text style={desktop ? styles.desktopTitle : styles.title}>Kích hoạt tài khoản</Text>
        <Text style={desktop ? styles.desktopSubtitle : styles.subtitle}>
          Tài khoản chưa được kích hoạt. Vui lòng nhập mã OTP 6 chữ số đã gửi tới email của bạn.
        </Text>
      </View>

      <Text style={desktop ? styles.desktopLabel : styles.label}>Mã OTP kích hoạt (6 chữ số)</Text>
      <TextInput
        style={[
          styles.input,
          desktop ? styles.desktopInput : null,
          { letterSpacing: 8, textAlign: 'center', fontSize: 20, fontWeight: 'bold' },
          focusedInput === 'activation' ? styles.inputFocused : null,
          activationError ? styles.inputError : null,
        ]}
        placeholder="------"
        placeholderTextColor="#94A3B8"
        value={activationCode}
        onChangeText={(text) => {
          setActivationCode(text);
          if (activationError) setActivationError('');
        }}
        autoCapitalize="none"
        keyboardType="number-pad"
        maxLength={6}
        onFocus={() => setFocusedInput('activation')}
        onBlur={() => setFocusedInput(null)}
        onSubmitEditing={handleVerifyActivation}
      />
      {activationError ? <Text style={styles.inlineError}>{activationError}</Text> : null}
      {debugOtp ? (
        <Text
          style={{
            fontSize: 12,
            fontWeight: '700',
            color: '#92400E',
            backgroundColor: '#FEF3C7',
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: 8,
            marginTop: 10,
            textAlign: 'center',
          }}
        >
          (DEV) Mã OTP thử nghiệm: {debugOtp}
        </Text>
      ) : null}

      <TouchableOpacity
        style={[styles.loginButton, desktop ? styles.desktopLoginButton : null]}
        onPress={handleVerifyActivation}
        disabled={loading}
      >
        {loading ? (
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
            <ActivityIndicator color="#FFF" size="small" />
            <Text style={styles.loginButtonText}>Đang xác thực kích hoạt...</Text>
          </View>
        ) : (
          <Text style={styles.loginButtonText}>Xác nhận kích hoạt →</Text>
        )}
      </TouchableOpacity>

      <Text style={styles.twoFactorEmailHint}>
        Mã được gửi tới: <Text style={{ fontWeight: '700' }}>{activationEmail}</Text>
      </Text>
      <TouchableOpacity style={styles.resendOtpRow} onPress={handleResendActivation} disabled={resendingActivation || loading}>
        <Text style={styles.resendOtpText}>
          {resendingActivation ? 'Đang gửi lại…' : 'Chưa nhận được mã? Gửi lại mã kích hoạt'}
        </Text>
      </TouchableOpacity>

      <TouchableOpacity
        style={[styles.homeLinkBtn, { marginTop: 12, height: desktop ? 42 : 46, justifyContent: 'center', alignItems: 'center' }]}
        onPress={() => {
          setShowActivationOtp(false);
          setActivationCode('');
          setActivationError('');
          setDebugOtp('');
        }}
      >
        <Text style={styles.homeLinkBtnText}>← Quay lại form đăng nhập</Text>
      </TouchableOpacity>
    </View>
  );

  return (
    <SafeAreaView style={styles.container}>
      {/* 1. TOP HEADER (Navigation Bar) */}
      <View style={styles.navbar}>
        <View style={styles.navbarContainer}>
          {/* Logo & Brand */}
          <TouchableOpacity style={styles.brandContainer} onPress={() => navigation.navigate('Welcome')}>
            <Image
              source={require('../../assets/logo.png')}
              style={styles.logoImage}
              resizeMode="contain"
            />
            <View>
              <Text style={styles.brandName}>NeuroScan AI</Text>
              <Text style={styles.brandSub}>ĐỘ CHÍNH XÁC LÂM SÀNG</Text>
            </View>
          </TouchableOpacity>

          {/* Back to Home Button on the Right */}
          <View style={styles.headerRight}>
            <TouchableOpacity
              style={styles.homeLinkBtn}
              onPress={() => navigation.navigate('Welcome')}
            >
              <Text style={styles.homeLinkBtnText}>← Quay lại Trang chủ</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>

      {/* Main Body */}
      {isDesktop ? (
        <View style={styles.desktopMainBody}>
          <View style={styles.desktopCard}>
            {/* Left Panel */}
            <View style={styles.leftPanel}>
              <Image
                source={require('../../assets/nero.png')}
                style={styles.leftPanelBg}
                resizeMode="cover"
              />
              <View style={styles.leftPanelOverlay} />
              <View style={styles.leftPanelContent}>
                <Text style={styles.leftPanelTextTitle}>
                  Chẩn đoán thông minh hơn với{' '}
                  <Text style={styles.leftPanelTextHighlight}>NeuroScan AI</Text>
                </Text>
                <Text style={styles.leftPanelTextDesc}>
                  Nền tảng hỗ trợ sàng lọc u não trên ảnh MRI và quản lý hồ sơ bệnh án điện tử. Kết luận cuối cùng do bác sĩ đưa ra.
                </Text>
              </View>
            </View>

            {/* Right Panel (Form) */}
            <View style={styles.rightPanel}>
              <ScrollView
                style={{ flex: 1 }}
                contentContainerStyle={styles.desktopScrollContainer}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
              >
                {showActivationOtp ? (
                  renderActivationOtpForm(true)
                ) : showTwoFactor ? (
                  <View style={styles.desktopForm}>
                    <View style={styles.desktopTitleContainer}>
                      <Text style={styles.desktopTitle}>Xác thực 2 lớp (2FA)</Text>
                      <Text style={styles.desktopSubtitle}>Mã OTP 6 chữ số đã được gửi tới email của bạn. Vui lòng nhập để hoàn tất đăng nhập.</Text>
                    </View>

                    <Text style={styles.desktopLabel}>Mã xác thực OTP (6 chữ số)</Text>
                    <TextInput
                      style={[
                        styles.input,
                        styles.desktopInput,
                        { letterSpacing: 8, textAlign: 'center', fontSize: 20, fontWeight: 'bold' },
                        focusedInput === 'twoFactor' ? styles.inputFocused : null,
                        twoFactorError ? styles.inputError : null
                      ]}
                      placeholder="------"
                      placeholderTextColor="#94A3B8"
                      value={twoFactorCode}
                      onChangeText={(text) => {
                        setTwoFactorCode(text);
                        if (twoFactorError) setTwoFactorError('');
                      }}
                      autoCapitalize="none"
                      keyboardType="number-pad"
                      maxLength={6}
                      onFocus={() => setFocusedInput('twoFactor')}
                      onBlur={() => setFocusedInput(null)}
                      onSubmitEditing={handleVerify2Factor}
                    />
                    {twoFactorError ? <Text style={styles.inlineError}>{twoFactorError}</Text> : null}
                    {debugOtp ? (
                      <Text
                        style={{
                          fontSize: 12, fontWeight: '700', color: '#92400E',
                          backgroundColor: '#FEF3C7', paddingHorizontal: 12, paddingVertical: 7,
                          borderRadius: 8, marginTop: 10, textAlign: 'center',
                        }}
                      >
                        (DEV) Mã OTP thử nghiệm: {debugOtp}
                      </Text>
                    ) : null}

                    <TouchableOpacity
                      style={[styles.loginButton, styles.desktopLoginButton]}
                      onPress={handleVerify2Factor}
                      disabled={loading}
                    >
                      {loading ? (
                        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                          <ActivityIndicator color="#FFF" size="small" />
                          <Text style={styles.loginButtonText}>Đang thiết lập kết nối an toàn...</Text>
                        </View>
                      ) : (
                        <Text style={styles.loginButtonText}>Xác nhận & Đăng nhập →</Text>
                      )}
                    </TouchableOpacity>

                    <Text style={styles.twoFactorEmailHint}>
                      Mã được gửi tới: <Text style={{ fontWeight: '700' }}>{twoFactorEmail}</Text>
                    </Text>
                    <TouchableOpacity style={styles.resendOtpRow} onPress={handleResend2FA} disabled={resendingOtp || loading}>
                      <Text style={styles.resendOtpText}>
                        {resendingOtp ? 'Đang gửi lại…' : 'Chưa nhận được mã? Gửi lại mã'}
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[styles.homeLinkBtn, { marginTop: 12, height: 42, justifyContent: 'center', alignItems: 'center' }]}
                      onPress={() => {
                        setShowTwoFactor(false);
                        setTwoFactorCode('');
                        setTwoFactorError('');
                        setDebugOtp('');
                      }}
                    >
                      <Text style={styles.homeLinkBtnText}>← Quay lại form đăng nhập</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <>
                    <View style={styles.desktopTitleContainer}>
                      <Text style={styles.desktopTitle}>Chào mừng trở lại</Text>
                      <Text style={styles.desktopSubtitle}>Vui lòng nhập thông tin để truy cập hệ thống</Text>
                    </View>

                    {/* Role Selection Tabs */}
                    <View style={styles.roleTabsContainer}>
                      <TouchableOpacity
                        style={[styles.roleTab, loginRole === 'patient' && styles.activeRoleTab]}
                        onPress={() => {
                          setLoginRole('patient');
                          setEmailError('');
                          setPasswordError('');
                        }}
                      >
                        <Text style={[styles.roleTabText, loginRole === 'patient' && styles.activeRoleTabText]}>
                          Dành cho Bệnh nhân
                        </Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.roleTab, loginRole === 'staff' && styles.activeRoleTab]}
                        onPress={() => {
                          setLoginRole('staff');
                          setLoginMethod('password');
                          setEmailError('');
                          setPasswordError('');
                          setOtpSent(false);
                        }}
                      >
                        <Text style={[styles.roleTabText, loginRole === 'staff' && styles.activeRoleTabText]}>
                          Bác sĩ / Nhân viên
                        </Text>
                      </TouchableOpacity>
                    </View>

                    {/* Method Tabs - Only show for patient */}
                    {loginRole === 'patient' && (
                      <View style={styles.methodTabsContainer}>
                        <TouchableOpacity
                          style={[styles.methodTab, loginMethod === 'password' && styles.activeMethodTab]}
                          onPress={() => {
                            setLoginMethod('password');
                            setEmailError('');
                            setPasswordError('');
                            setOtpSent(false);
                          }}
                        >
                          <Text style={[styles.methodTabText, loginMethod === 'password' && styles.activeMethodTabText]}>
                            Mật khẩu
                          </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.methodTab, loginMethod === 'otp' && styles.activeMethodTab]}
                          onPress={() => {
                            setLoginMethod('otp');
                            setEmailError('');
                            setPasswordError('');
                            setOtpSent(false);
                          }}
                        >
                          <Text style={[styles.methodTabText, loginMethod === 'otp' && styles.activeMethodTabText]}>
                            Mã OTP
                          </Text>
                        </TouchableOpacity>
                      </View>
                    )}

                    {/* Inputs */}
                    <View style={styles.desktopForm}>
                      <Text style={styles.desktopLabel}>
                        {loginRole === 'staff'
                          ? 'Mã nhân sự hoặc Email nội bộ'
                          : loginMethod === 'otp'
                            ? 'Số điện thoại'
                            : 'Số điện thoại hoặc Email'}
                      </Text>
                      <TextInput
                        style={[
                          styles.input,
                          styles.desktopInput,
                          focusedInput === 'email' ? styles.inputFocused : null,
                          emailError ? styles.inputError : null
                        ]}
                        placeholder={
                          loginRole === 'staff'
                            ? 'Nhập mã nhân sự hoặc email'
                            : loginMethod === 'otp'
                              ? 'Nhập 10 số điện thoại'
                              : 'Nhập số điện thoại hoặc email'
                        }
                        placeholderTextColor="#94A3B8"
                        value={email}
                        onChangeText={(text) => {
                          setEmail(text);
                          if (emailError) setEmailError('');
                        }}
                        autoCapitalize="none"
                        keyboardType={loginRole === 'patient' && loginMethod === 'otp' ? 'phone-pad' : 'email-address'}
                        editable={loginMethod === 'otp' ? !otpSent : true}
                        onFocus={() => setFocusedInput('email')}
                        onBlur={() => setFocusedInput(null)}
                        onSubmitEditing={handleLogin}
                      />
                      {emailError ? <Text style={styles.inlineError}>{emailError}</Text> : null}

                      {loginMethod === 'password' ? (
                        <>
                          <View style={styles.passwordHeader}>
                            <Text style={styles.desktopLabel}>Mật khẩu</Text>
                            <TouchableOpacity onPress={() => setShowForgotModal(true)}>
                              <Text style={styles.forgotText}>Quên mật khẩu?</Text>
                            </TouchableOpacity>
                          </View>
                          <View style={[styles.passwordContainer, styles.desktopPasswordContainer]}>
                            <TextInput
                              style={[
                                styles.passwordInput,
                                styles.desktopPasswordInput,
                                focusedInput === 'password' ? styles.inputFocused : null,
                                passwordError ? styles.inputError : null
                              ]}
                              placeholder="••••••••"
                              placeholderTextColor="#94A3B8"
                              secureTextEntry={!showPassword}
                              value={password}
                              onChangeText={(text) => {
                                setPassword(text);
                                if (passwordError) setPasswordError('');
                              }}
                              autoCapitalize="none"
                              onFocus={() => setFocusedInput('password')}
                              onBlur={() => setFocusedInput(null)}
                              onSubmitEditing={handleLogin}
                            />
                            <TouchableOpacity style={[styles.eyeButton, styles.desktopEyeButton]} onPress={() => setShowPassword(!showPassword)}>
                              {showPassword ? <EyeOff size={18} color="#64748B" /> : <Eye size={18} color="#64748B" />}
                            </TouchableOpacity>
                          </View>
                          {passwordError ? <Text style={styles.inlineError}>{passwordError}</Text> : null}
                        </>
                      ) : otpSent ? (
                        <>
                          <View style={styles.passwordHeader}>
                            <Text style={styles.desktopLabel}>Mã xác thực OTP (Xem log ở server)</Text>
                          </View>
                          <View style={[styles.passwordContainer, styles.desktopPasswordContainer]}>
                            <TextInput
                              style={[
                                styles.passwordInput,
                                styles.desktopPasswordInput,
                                { letterSpacing: 4, textAlign: 'center', fontWeight: 'bold' },
                                focusedInput === 'otp' ? styles.inputFocused : null,
                                passwordError ? styles.inputError : null
                              ]}
                              placeholder="Nhập 6 chữ số"
                              placeholderTextColor="#94A3B8"
                              keyboardType="number-pad"
                              maxLength={6}
                              value={otpCode}
                              onChangeText={(text) => {
                                setOtpCode(text);
                                if (passwordError) setPasswordError('');
                              }}
                              onFocus={() => setFocusedInput('otp')}
                              onBlur={() => setFocusedInput(null)}
                              onSubmitEditing={handleLogin}
                            />
                            <TouchableOpacity
                              style={[styles.eyeButton, styles.desktopEyeButton, { right: 10, width: 80, height: 40, justifyContent: 'center' }]}
                              onPress={() => setOtpSent(false)}
                            >
                              <Text style={{ fontSize: 11, color: '#15803D', fontWeight: '600' }}>Gửi lại mã</Text>
                            </TouchableOpacity>
                          </View>
                          {passwordError ? <Text style={styles.inlineError}>{passwordError}</Text> : null}
                        </>
                      ) : null}

                      {/* Security Remember checkbox */}
                      <TouchableOpacity
                        style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 20, marginTop: 4 }}
                        onPress={() => setRememberMe(!rememberMe)}
                      >
                        <View style={{
                          width: 18,
                          height: 18,
                          borderRadius: 4,
                          borderWidth: 1.5,
                          borderColor: rememberMe ? '#0891B2' : '#94A3B8',
                          backgroundColor: rememberMe ? '#0891B2' : 'transparent',
                          alignItems: 'center',
                          justifyContent: 'center',
                          marginRight: 8
                        }}>
                          {rememberMe && <Check size={13} color="#FFFFFF" strokeWidth={3} />}
                        </View>
                        <Text style={{ fontSize: 12, color: '#64748B', flex: 1 }}>
                          Lưu thông tin đăng nhập <Text style={{ color: '#C2410C', fontWeight: '600' }}>(Không khuyến nghị trên thiết bị công cộng)</Text>
                        </Text>
                      </TouchableOpacity>

                      {/* Login Button */}
                      <TouchableOpacity style={[styles.loginButton, styles.desktopLoginButton]} onPress={handleLogin} disabled={loading}>
                        {loading ? (
                          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                            <ActivityIndicator color="#FFF" size="small" />
                            <Text style={styles.loginButtonText}>Đang thiết lập kết nối an toàn...</Text>
                          </View>
                        ) : (
                          <Text style={styles.loginButtonText}>
                            {loginMethod === 'password'
                              ? 'Đăng nhập →'
                              : otpSent
                                ? 'Xác nhận & Đăng nhập →'
                                : 'Gửi mã OTP →'}
                          </Text>
                        )}
                      </TouchableOpacity>
                    </View>

                    {loginRole === 'patient' && (
                      <>
                        {/* Divider */}
                        <View style={styles.desktopDividerContainer}>
                          <View style={styles.dividerLine} />
                          <Text style={styles.dividerText}>HOẶC ĐĂNG NHẬP VỚI</Text>
                          <View style={styles.dividerLine} />
                        </View>

                        {/* SSO Grid */}
                        <View style={styles.desktopSsoContainer}>
                          <TouchableOpacity style={[styles.ssoButton, styles.desktopSsoButton, { width: '100%' }]} onPress={handleGoogleLogin}>
                            <Text style={styles.googleIcon}>G</Text>
                            <Text style={styles.ssoButtonText}>Google</Text>
                          </TouchableOpacity>
                        </View>
                      </>
                    )}

                    {/* Sign up Link */}
                    <View style={styles.desktopRegisterContainer}>
                      <Text style={styles.registerText}>Chưa có tài khoản? </Text>
                      <TouchableOpacity onPress={() => navigation.navigate('Register')}>
                        <Text style={styles.registerLink}>Đăng ký ngay →</Text>
                      </TouchableOpacity>
                    </View>
                  </>
                )}

              </ScrollView>
            </View>
          </View>
        </View>
      ) : (
        <ScrollView
          style={styles.mainBody}
          contentContainerStyle={styles.scrollContainer}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={true}
        >
          {showActivationOtp ? (
            renderActivationOtpForm(false)
          ) : showTwoFactor ? (
            <View style={styles.form}>
              <Text style={styles.title}>Xác thực 2 lớp (2FA)</Text>
              <Text style={styles.subtitle}>Mã OTP 6 chữ số đã được gửi tới email của bạn. Vui lòng nhập để hoàn tất đăng nhập.</Text>

              <Text style={styles.label}>Mã xác thực OTP (6 chữ số)</Text>
              <TextInput
                style={[
                  styles.input,
                  { letterSpacing: 8, textAlign: 'center', fontSize: 20, fontWeight: 'bold' },
                  focusedInput === 'twoFactor' ? styles.inputFocused : null,
                  twoFactorError ? styles.inputError : null
                ]}
                placeholder="------"
                placeholderTextColor="#94A3B8"
                value={twoFactorCode}
                onChangeText={(text) => {
                  setTwoFactorCode(text);
                  if (twoFactorError) setTwoFactorError('');
                }}
                autoCapitalize="none"
                keyboardType="number-pad"
                maxLength={6}
                onFocus={() => setFocusedInput('twoFactor')}
                onBlur={() => setFocusedInput(null)}
                onSubmitEditing={handleVerify2Factor}
              />
              {twoFactorError ? <Text style={styles.inlineError}>{twoFactorError}</Text> : null}
              {debugOtp ? (
                <Text
                  style={{
                    fontSize: 12, fontWeight: '700', color: '#92400E',
                    backgroundColor: '#FEF3C7', paddingHorizontal: 12, paddingVertical: 7,
                    borderRadius: 8, marginTop: 10, textAlign: 'center',
                  }}
                >
                  (DEV) Mã OTP thử nghiệm: {debugOtp}
                </Text>
              ) : null}

              <TouchableOpacity
                style={styles.loginButton}
                onPress={handleVerify2Factor}
                disabled={loading}
              >
                {loading ? (
                  <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                    <ActivityIndicator color="#FFF" size="small" />
                    <Text style={styles.loginButtonText}>Đang thiết lập kết nối an toàn...</Text>
                  </View>
                ) : (
                  <Text style={styles.loginButtonText}>Xác nhận & Đăng nhập →</Text>
                )}
              </TouchableOpacity>

              <Text style={styles.twoFactorEmailHint}>
                Mã được gửi tới: <Text style={{ fontWeight: '700' }}>{twoFactorEmail}</Text>
              </Text>
              <TouchableOpacity style={styles.resendOtpRow} onPress={handleResend2FA} disabled={resendingOtp || loading}>
                <Text style={styles.resendOtpText}>
                  {resendingOtp ? 'Đang gửi lại…' : 'Chưa nhận được mã? Gửi lại mã'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.homeLinkBtn, { marginTop: 12, height: 46, justifyContent: 'center', alignItems: 'center' }]}
                onPress={() => {
                  setShowTwoFactor(false);
                  setTwoFactorCode('');
                  setTwoFactorError('');
                  setDebugOtp('');
                }}
              >
                <Text style={styles.homeLinkBtnText}>← Quay lại form đăng nhập</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <>
              {/* Title */}
              <Text style={styles.title}>Chào mừng trở lại</Text>
              <Text style={styles.subtitle}>Vui lòng nhập thông tin để truy cập hệ thống</Text>

              {/* Inputs */}
              <View style={styles.form}>
                {/* Role Selection Tabs */}
                <View style={styles.roleTabsContainer}>
                  <TouchableOpacity
                    style={[styles.roleTab, loginRole === 'patient' && styles.activeRoleTab]}
                    onPress={() => {
                      setLoginRole('patient');
                      setEmailError('');
                      setPasswordError('');
                    }}
                  >
                    <Text style={[styles.roleTabText, loginRole === 'patient' && styles.activeRoleTabText]}>
                      Dành cho Bệnh nhân
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.roleTab, loginRole === 'staff' && styles.activeRoleTab]}
                    onPress={() => {
                      setLoginRole('staff');
                      setLoginMethod('password');
                      setEmailError('');
                      setPasswordError('');
                      setOtpSent(false);
                    }}
                  >
                    <Text style={[styles.roleTabText, loginRole === 'staff' && styles.activeRoleTabText]}>
                      Bác sĩ / Nhân viên
                    </Text>
                  </TouchableOpacity>
                </View>

                {/* Method Tabs - Only show for patient */}
                {loginRole === 'patient' && (
                  <View style={styles.methodTabsContainer}>
                    <TouchableOpacity
                      style={[styles.methodTab, loginMethod === 'password' && styles.activeMethodTab]}
                      onPress={() => {
                        setLoginMethod('password');
                        setEmailError('');
                        setPasswordError('');
                        setOtpSent(false);
                      }}
                    >
                      <Text style={[styles.methodTabText, loginMethod === 'password' && styles.activeMethodTabText]}>
                        Mật khẩu
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.methodTab, loginMethod === 'otp' && styles.activeMethodTab]}
                      onPress={() => {
                        setLoginMethod('otp');
                        setEmailError('');
                        setPasswordError('');
                        setOtpSent(false);
                      }}
                    >
                      <Text style={[styles.methodTabText, loginMethod === 'otp' && styles.activeMethodTabText]}>
                        Mã OTP
                      </Text>
                    </TouchableOpacity>
                  </View>
                )}

                <Text style={styles.label}>
                  {loginRole === 'staff'
                    ? 'Mã nhân sự hoặc Email nội bộ'
                    : loginMethod === 'otp'
                      ? 'Số điện thoại'
                      : 'Số điện thoại hoặc Email'}
                </Text>
                <TextInput
                  style={[
                    styles.input,
                    focusedInput === 'email' ? styles.inputFocused : null,
                    emailError ? styles.inputError : null
                  ]}
                  placeholder={
                    loginRole === 'staff'
                      ? 'Nhập mã nhân sự hoặc email'
                      : loginMethod === 'otp'
                        ? 'Nhập 10 số điện thoại'
                        : 'Nhập số điện thoại hoặc email'
                  }
                  placeholderTextColor="#94A3B8"
                  value={email}
                  onChangeText={(text) => {
                    setEmail(text);
                    if (emailError) setEmailError('');
                  }}
                  autoCapitalize="none"
                  keyboardType={loginRole === 'patient' && loginMethod === 'otp' ? 'phone-pad' : 'email-address'}
                  editable={loginMethod === 'otp' ? !otpSent : true}
                  onFocus={() => setFocusedInput('email')}
                  onBlur={() => setFocusedInput(null)}
                  onSubmitEditing={handleLogin}
                />
                {emailError ? <Text style={styles.inlineError}>{emailError}</Text> : null}

                {loginMethod === 'password' ? (
                  <>
                    <View style={styles.passwordHeader}>
                      <Text style={styles.label}>Mật khẩu</Text>
                      <TouchableOpacity onPress={() => setShowForgotModal(true)}>
                        <Text style={styles.forgotText}>Quên mật khẩu?</Text>
                      </TouchableOpacity>
                    </View>
                    <View style={styles.passwordContainer}>
                      <TextInput
                        style={[
                          styles.passwordInput,
                          focusedInput === 'password' ? styles.inputFocused : null,
                          passwordError ? styles.inputError : null
                        ]}
                        placeholder="••••••••"
                        placeholderTextColor="#94A3B8"
                        secureTextEntry={!showPassword}
                        value={password}
                        onChangeText={(text) => {
                          setPassword(text);
                          if (passwordError) setPasswordError('');
                        }}
                        autoCapitalize="none"
                        onFocus={() => setFocusedInput('password')}
                        onBlur={() => setFocusedInput(null)}
                        onSubmitEditing={handleLogin}
                      />
                      <TouchableOpacity style={styles.eyeButton} onPress={() => setShowPassword(!showPassword)}>
                        {showPassword ? <EyeOff size={18} color="#64748B" /> : <Eye size={18} color="#64748B" />}
                      </TouchableOpacity>
                    </View>
                    {passwordError ? <Text style={styles.inlineError}>{passwordError}</Text> : null}
                  </>
                ) : otpSent ? (
                  <>
                    <View style={styles.passwordHeader}>
                      <Text style={styles.label}>Mã xác thực OTP (Xem log ở server)</Text>
                    </View>
                    <View style={styles.passwordContainer}>
                      <TextInput
                        style={[
                          styles.passwordInput,
                          { letterSpacing: 4, textAlign: 'center', fontWeight: 'bold' },
                          focusedInput === 'otp' ? styles.inputFocused : null,
                          passwordError ? styles.inputError : null
                        ]}
                        placeholder="Nhập 6 chữ số"
                        placeholderTextColor="#94A3B8"
                        keyboardType="number-pad"
                        maxLength={6}
                        value={otpCode}
                        onChangeText={(text) => {
                          setOtpCode(text);
                          if (passwordError) setPasswordError('');
                        }}
                        onFocus={() => setFocusedInput('otp')}
                        onBlur={() => setFocusedInput(null)}
                        onSubmitEditing={handleLogin}
                      />
                      <TouchableOpacity
                        style={[styles.eyeButton, { right: 10, width: 80, height: 50, justifyContent: 'center' }]}
                        onPress={() => setOtpSent(false)}
                      >
                        <Text style={{ fontSize: 11, color: '#15803D', fontWeight: '600' }}>Gửi lại mã</Text>
                      </TouchableOpacity>
                    </View>
                    {passwordError ? <Text style={styles.inlineError}>{passwordError}</Text> : null}
                  </>
                ) : null}

                {/* Security Remember checkbox */}
                <TouchableOpacity
                  style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 20, marginTop: 4 }}
                  onPress={() => setRememberMe(!rememberMe)}
                >
                  <View style={{
                    width: 18,
                    height: 18,
                    borderRadius: 4,
                    borderWidth: 1.5,
                    borderColor: rememberMe ? '#0891B2' : '#94A3B8',
                    backgroundColor: rememberMe ? '#0891B2' : 'transparent',
                    alignItems: 'center',
                    justifyContent: 'center',
                    marginRight: 8
                  }}>
                    {rememberMe && <Check size={13} color="#FFFFFF" strokeWidth={3} />}
                  </View>
                  <Text style={{ fontSize: 12, color: '#64748B', flex: 1 }}>
                    Lưu thông tin đăng nhập <Text style={{ color: '#C2410C', fontWeight: '600' }}>(Không khuyến nghị trên thiết bị công cộng)</Text>
                  </Text>
                </TouchableOpacity>

                {/* Login Button */}
                <TouchableOpacity style={styles.loginButton} onPress={handleLogin} disabled={loading}>
                  {loading ? (
                    <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                      <ActivityIndicator color="#FFF" size="small" />
                      <Text style={styles.loginButtonText}>Đang thiết lập kết nối an toàn...</Text>
                    </View>
                  ) : (
                    <Text style={styles.loginButtonText}>
                      {loginMethod === 'password'
                        ? 'Đăng nhập →'
                        : otpSent
                          ? 'Xác nhận & Đăng nhập →'
                          : 'Gửi mã OTP →'}
                    </Text>
                  )}
                </TouchableOpacity>
              </View>

              {loginRole === 'patient' && (
                <>
                  {/* Divider */}
                  <View style={styles.dividerContainer}>
                    <View style={styles.dividerLine} />
                    <Text style={styles.dividerText}>HOẶC ĐĂNG NHẬP VỚI</Text>
                    <View style={styles.dividerLine} />
                  </View>

                  {/* SSO Grid */}
                  <View style={styles.ssoContainer}>
                    <TouchableOpacity style={[styles.ssoButton, { width: '100%' }]} onPress={handleGoogleLogin}>
                      <Text style={styles.googleIcon}>G</Text>
                      <Text style={styles.ssoButtonText}>Google</Text>
                    </TouchableOpacity>
                  </View>
                </>
              )}

              {/* Sign up Link */}
              <View style={styles.registerContainer}>
                <Text style={styles.registerText}>Chưa có tài khoản? </Text>
                <TouchableOpacity onPress={() => navigation.navigate('Register')}>
                  <Text style={styles.registerLink}>Đăng ký ngay →</Text>
                </TouchableOpacity>
              </View>
            </>
          )}

        </ScrollView>
      )}

      {/* Footer */}
      <View style={styles.footer}>
        <Text style={styles.hotlineText}>
          Bạn gặp khó khăn khi đăng nhập? Gọi ngay Hotline:{' '}
          <Text style={styles.hotlineLink}>0236 3650 676</Text>
        </Text>
        <View style={styles.footerLinkRow}>
          <TouchableOpacity onPress={() => navigation.navigate('Support')}>
            <Text style={styles.footerLink}>Hỗ trợ kỹ thuật</Text>
          </TouchableOpacity>
          <Text style={styles.footerDot}>·</Text>
          <Text style={styles.footerCopyright}>© 2026 NeuroScan AI</Text>
        </View>
      </View>

      {/* Forgot Password Modal */}
      <ForgotPasswordModal
        visible={showForgotModal}
        onClose={() => setShowForgotModal(false)}
        defaultEmail={email}
        theme="light"
        onSuccess={(resetEmail) => {
          setShowForgotModal(false);
          if (resetEmail) setEmail(resetEmail);
          showAlert('success', 'Đặt lại mật khẩu thành công', 'Vui lòng đăng nhập bằng mật khẩu mới.');
        }}
      />

      {/* Custom Alert Modal */}
      <Modal visible={customAlert.visible} transparent animationType="fade">
        <View style={styles.alertOverlay}>
          <View style={styles.alertCard}>
            <View style={[
              styles.alertIconCircle,
              customAlert.type === 'success' && { backgroundColor: '#F0FDF4' },
              customAlert.type === 'error' && { backgroundColor: '#FEF2F2' },
              customAlert.type === 'info' && { backgroundColor: '#EFF6FF' },
            ]}>
              {customAlert.type === 'success' && <CheckCircle2 size={28} color="#059669" />}
              {customAlert.type === 'error' && <AlertCircle size={28} color="#DC2626" />}
              {customAlert.type === 'info' && <Info size={28} color="#0891B2" />}
            </View>
            <Text style={styles.alertTitle}>{customAlert.title}</Text>
            <Text style={styles.alertMessage}>{customAlert.message}</Text>
            <TouchableOpacity
              style={[
                styles.alertButton,
                customAlert.type === 'success' && { backgroundColor: '#15803D' },
                customAlert.type === 'error' && { backgroundColor: '#DC2626' },
                customAlert.type === 'info' && { backgroundColor: '#2563EB' },
              ]}
              onPress={closeCustomAlert}
            >
              <Text style={styles.alertButtonText}>Tiếp tục</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
};

;


export default LoginScreen;
