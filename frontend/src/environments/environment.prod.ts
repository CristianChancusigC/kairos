export const environment = {
  production: true,
  apiUrl: 'https://ca-kairos-dev-backend.livelycliff-535a27c8.eastus.azurecontainerapps.io', // $BACKEND_URL
  googleClientId: '397447610525-j0qmtvhoald7pknjtmsinsg70805aptl.apps.googleusercontent.com',
  entra: {
    clientId: 'e1729772-ca92-4995-8dca-42ec2bf84217',
    authority: 'https://kairosfinanza.ciamlogin.com/3f746aec-db6f-45e0-b0af-649b5823de88',
    knownAuthority: 'kairosfinanza.ciamlogin.com',
    redirectUri: 'https://proud-mud-04931220f.4.azurestaticapps.net', // $FRONTEND_URL
    apiScope: 'api://cb69a2b7-6fb7-40d7-a3a1-83ad97099517/access_as_user',
  },
};