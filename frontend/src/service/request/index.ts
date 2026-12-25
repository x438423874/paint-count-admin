import type { AxiosResponse } from 'axios';
import { BACKEND_ERROR_CODE, createFlatRequest, createRequest } from '@sa/axios';
import { useAuthStore } from '@/store/modules/auth';
import { localStg } from '@/utils/storage';
import { getServiceBaseURL } from '@/utils/service';
import { $t } from '@/locales';
import { getAuthorization, handleExpiredRequest, showErrorMsg, tryProactiveRefresh } from './shared';
import type { RequestInstanceState } from './type';

const isHttpProxy = import.meta.env.DEV && import.meta.env.VITE_HTTP_PROXY === 'Y';
const { baseURL, otherBaseURL } = getServiceBaseURL(import.meta.env, isHttpProxy);

/** 将 class-validator 返回的嵌套 errors 结构拍平为一维的中文提示数组 */
function flattenValidationErrors(errors: Record<string, unknown> | null | undefined): string[] {
  if (!errors || typeof errors !== 'object') return [];

  const result: string[] = [];

  for (const value of Object.values(errors)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string') result.push(item);
      }
    } else if (value && typeof value === 'object') {
      result.push(...flattenValidationErrors(value as Record<string, unknown>));
    }
  }

  return result;
}

/** 主动刷新失败的中止标记（不带双下划线前缀，避免 no-underscore-dangle） */
const AUTH_ABORT_FLAG = 'authAborted';

function markAuthAbort(error: Error): void {
  (error as unknown as Record<string, unknown>)[AUTH_ABORT_FLAG] = true;
}

function isAuthAbort(error: unknown): boolean {
  return Boolean((error as unknown as Record<string, unknown> | null)?.[AUTH_ABORT_FLAG]);
}

function resolveErrorMessage(error: any): string {
  let message = error.response?.data.message ?? error.message;

  // 无响应（断网/超时）：axios 默认文案是英文的 Network Error，替换为可读提示
  if (!error.response) {
    message = /timeout/i.test(String(error.message)) ? '请求超时，请稍后重试' : '网络异常，请检查网络连接';
  }

  // get backend error message and code
  if (error.code === BACKEND_ERROR_CODE) {
    message = error.response?.data?.message ?? message;
  }

  // 参数校验失败（422）：把字段级错误拼成可读提示，而不是只显示“参数校验失败”
  if (error.response?.status === 422) {
    const validationErrors = (error.response?.data as any)?.error?.errors ?? (error.response?.data as any)?.errors;
    const msgs = flattenValidationErrors(validationErrors);
    if (msgs.length > 0) {
      message = msgs.join('；');
    }
  }

  return message;
}

function shouldSuppressErrorMessage(error: any): boolean {
  const backendErrorCode =
    error.code === BACKEND_ERROR_CODE
      ? String(error.response?.data?.code ?? (error.response?.data as any)?.statusCode ?? '')
      : '';
  const httpStatus = error.response?.status;
  const modalLogoutCodes = import.meta.env.VITE_SERVICE_MODAL_LOGOUT_CODES?.split(',') || [];
  const expiredTokenCodes = import.meta.env.VITE_SERVICE_EXPIRED_TOKEN_CODES?.split(',') || [];

  return (
    isAuthAbort(error) ||
    // 409 乐观锁冲突由业务页面弹冲突处理窗口接管，不弹全局 Toast（避免与弹窗重复且一闪而过）
    httpStatus === 409 ||
    // the error message is displayed in the modal
    modalLogoutCodes.includes(backendErrorCode) ||
    // when the token is expired, refresh token and retry request, so no need to show error message
    expiredTokenCodes.includes(backendErrorCode) ||
    httpStatus === 401 ||
    // 登录失败由登录表单内提示（账号或密码不正确），不使用 Toast
    error.config?.url === '/auth/login'
  );
}

export const request = createFlatRequest<App.Service.Response, RequestInstanceState>(
  {
    baseURL,
    headers: {
      apifoxToken: 'XL299LiMEDZ0H5h3A29PxwQXdMJqWyY2'
    }
  },
  {
    async onRequest(config) {
      // 刷新接口自身不走主动刷新，否则会递归触发刷新
      if (config.url !== '/auth/refreshToken') {
        const refreshed = await tryProactiveRefresh();
        if (!refreshed) {
          // 主动刷新失败（token 已失效），终止本次请求，避免发送无 token 的脏请求
          const authAbort = new Error('token 刷新失败，请求已中止');
          markAuthAbort(authAbort);
          throw authAbort;
        }
      }
      const Authorization = getAuthorization();
      Object.assign(config.headers, { Authorization });

      return config;
    },
    isBackendSuccess(response) {
      // when the backend response code is "0000"(default), it means the request is success
      // to change this logic by yourself, you can modify the `VITE_SERVICE_SUCCESS_CODE` in `.env` file
      return String(response.data.code) === import.meta.env.VITE_SERVICE_SUCCESS_CODE;
    },
    async onBackendFail(response, instance) {
      const authStore = useAuthStore();
      const responseCode = String(response.data.code ?? (response.data as any).statusCode);
      const httpStatus = response.status;

      function handleLogout() {
        authStore.resetStore();
      }

      function logoutAndCleanup() {
        handleLogout();
        window.removeEventListener('beforeunload', handleLogout);

        request.state.errMsgStack = request.state.errMsgStack.filter(msg => msg !== response.data.message);
      }

      // when the backend response code is in `logoutCodes`, it means the user will be logged out and redirected to login page
      const logoutCodes = import.meta.env.VITE_SERVICE_LOGOUT_CODES?.split(',') || [];
      if (logoutCodes.includes(responseCode)) {
        handleLogout();
        return null;
      }

      // when the backend response code is in `modalLogoutCodes`, it means the user will be logged out by displaying a modal
      const modalLogoutCodes = import.meta.env.VITE_SERVICE_MODAL_LOGOUT_CODES?.split(',') || [];
      if (modalLogoutCodes.includes(responseCode) && !request.state.errMsgStack?.includes(response.data.message)) {
        request.state.errMsgStack = [...(request.state.errMsgStack || []), response.data.message];

        // prevent the user from refreshing the page
        window.addEventListener('beforeunload', handleLogout);

        window.$dialog?.error({
          title: $t('common.error'),
          content: response.data.message,
          positiveText: $t('common.confirm'),
          maskClosable: false,
          closeOnEsc: false,
          onPositiveClick() {
            logoutAndCleanup();
          },
          onClose() {
            logoutAndCleanup();
          }
        });

        return null;
      }

      // when the backend response code is in `expiredTokenCodes`, it means the token is expired, and refresh token
      // the api `refreshToken` can not return error code in `expiredTokenCodes`, otherwise it will be a dead loop, should return `logoutCodes` or `modalLogoutCodes`
      // 注意：refreshToken 自身的 401 不能再次触发刷新，否则会死循环；其失败由 handleRefreshToken 内部登出处理
      const expiredTokenCodes = import.meta.env.VITE_SERVICE_EXPIRED_TOKEN_CODES?.split(',') || [];
      if (
        (expiredTokenCodes.includes(responseCode) || httpStatus === 401) &&
        response.config.url !== '/auth/refreshToken'
      ) {
        const success = await handleExpiredRequest();
        if (success) {
          const Authorization = getAuthorization();
          Object.assign(response.config.headers, { Authorization });

          return instance.request(response.config) as Promise<AxiosResponse>;
        }
      }

      return null;
    },
    transformBackendResponse(response) {
      return response.data.data;
    },
    onError(error) {
      // when the request is fail, you can show error message
      if (shouldSuppressErrorMessage(error)) return;
      showErrorMsg(request.state, resolveErrorMessage(error));
    }
  }
);

export const demoRequest = createRequest<App.Service.DemoResponse>(
  {
    baseURL: otherBaseURL.demo
  },
  {
    async onRequest(config) {
      const { headers } = config;

      // set token
      const token = localStg.get('token');
      const Authorization = token ? `Bearer ${token}` : null;
      Object.assign(headers, { Authorization });

      return config;
    },
    isBackendSuccess(response) {
      // when the backend response code is "200", it means the request is success
      // you can change this logic by yourself
      return response.data.status === '200';
    },
    async onBackendFail(_response) {
      // when the backend response code is not "200", it means the request is fail
      // for example: the token is expired, refresh token and retry request
    },
    transformBackendResponse(response) {
      return response.data.result;
    },
    onError(error) {
      // when the request is fail, you can show error message

      let message = error.message;

      // show backend error message
      if (error.code === BACKEND_ERROR_CODE) {
        message = error.response?.data?.message ?? message;
      }

      window.$message?.error(message);
    }
  }
);
