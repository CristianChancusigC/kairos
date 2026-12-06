@description('Prefijo base para los recursos de Kairos')
param appName string = 'kairos'

@description('Entorno de despliegue (dev, prod)')
param env string = 'dev'

@description('Región de Azure (eastus2 soporta Static Web Apps y está en Virginia junto a Neon)')
param location string = resourceGroup().location

// Sufijo único para nombres globales (ACR y Key Vault)
var uniqueSuffix = uniqueString(resourceGroup().id)
var baseName = '${appName}-${env}'
var acrName = toLower(replace('${appName}${env}${uniqueSuffix}', '-', ''))
var kvName = take('kv-${baseName}-${uniqueSuffix}', 24)

// 1. Log Analytics Workspace (capa gratuita hasta 5 GB/mes)
resource logAnalytics 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'law-${baseName}'
  location: location
  properties: {
    sku: {
      name: 'PerGB2018'
    }
    retentionInDays: 30
  }
}

// 2. Application Insights
resource appInsights 'Microsoft.Insights/components@2020-02-02' = {
  name: 'appi-${baseName}'
  location: location
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: logAnalytics.id
  }
}

// 3. Azure Container Registry (Basic)
resource acr 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: take(acrName, 50)
  location: location
  sku: {
    name: 'Basic'
  }
  properties: {
    adminUserEnabled: true
  }
}

// 4. Azure Key Vault (RBAC habilitado)
resource keyVault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: kvName
  location: location
  properties: {
    sku: {
      family: 'A'
      name: 'standard'
    }
    tenantId: subscription().tenantId
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 7
  }
}

// 5. Container Apps Environment (Consumption)
resource containerAppsEnv 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: 'cae-${baseName}'
  location: location
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logAnalytics.properties.customerId
        sharedKey: logAnalytics.listKeys().primarySharedKey
      }
    }
  }
}

// 6. Container App para el Backend (FastAPI) con scale-to-zero
resource backendApp 'Microsoft.App/containerApps@2024-03-01' = {
  name: 'ca-${baseName}-backend'
  location: location
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    managedEnvironmentId: containerAppsEnv.id
    configuration: {
      ingress: {
        external: true
        targetPort: 8000
        transport: 'auto'
      }
      registries: [
        {
          server: acr.properties.loginServer
          username: acr.listCredentials().username
          passwordSecretRef: 'acr-password'
        }
      ]
      secrets: [
        {
          name: 'acr-password'
          value: acr.listCredentials().passwords[0].value
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'kairos-backend'
          // Imagen inicial temporal; se reemplaza al hacer push a ACR
          image: 'mcr.microsoft.com/azuredocs/containerapps-helloworld:latest'
          resources: {
            cpu: json('0.25')
            memory: '0.5Gi'
          }
          env: [
            {
              name: 'APPLICATIONINSIGHTS_CONNECTION_STRING'
              value: appInsights.properties.ConnectionString
            }
          ]
        }
      ]
      scale: {
        minReplicas: 0
        maxReplicas: 1
      }
    }
  }
}

// 7. Azure Static Web App (Free) para Angular 21
resource frontendApp 'Microsoft.Web/staticSites@2023-12-01' = {
  name: 'swa-${baseName}-frontend'
  location: 'eastus2'
  sku: {
    name: 'Free'
    tier: 'Free'
  }
  properties: {}
}

// Salidas útiles para los siguientes pasos
output acrLoginServer string = acr.properties.loginServer
output acrName string = acr.name
output keyVaultName string = keyVault.name
output backendUrl string = 'https://${backendApp.properties.configuration.ingress.fqdn}'
output frontendUrl string = 'https://${frontendApp.properties.defaultHostname}'
