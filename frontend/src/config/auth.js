import { WebStorageStateStore } from "oidc-client-ts";

export const authConfig = {
  authority: import.meta.env.VITE_COGNITO_AUTHORITY,

  client_id: import.meta.env.VITE_COGNITO_CLIENT_ID,

  redirect_uri: import.meta.env.VITE_COGNITO_REDIRECT_URI,

  response_type: "code",

  scope: "openid email aws.cognito.signin.user.admin",

  userStore: new WebStorageStateStore({
    store: window.sessionStorage,
  }),

  automaticSilentRenew: false,

  onSigninCallback: () => {
    window.history.replaceState(
      {},
      document.title,
      window.location.pathname
    );
  },
};