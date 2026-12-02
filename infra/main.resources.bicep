targetScope = 'resourceGroup'

@description('Azure region for all resources.')
param location string

@maxLength(26)
@description('Base application name used to derive Azure resource names and tags.')
param appName string

@maxLength(32)
@description('Deployment environment name used in tags and environment-specific configuration.')
param environmentName string

@description('External PostgreSQL server fully qualified domain name.')
param postgresServerFqdn string

@description('Least-privilege PostgreSQL runtime login used by the API.')
param postgresRuntimeLogin string

@secure()
@description('Least-privilege PostgreSQL runtime password used by the API.')
param postgresRuntimePassword string

@description('External PostgreSQL database name.')
param postgresDatabaseName string

@description('Container image for the API app.')
param apiImage string

@description('Whether to configure liveness and readiness probes. Disable only while bootstrap images are running.')
param enableContainerAppProbes bool = true

@description('Container image for the web app.')
param webImage string

@description('Container image for the admin app.')
param adminImage string

param publicWebUrl string
param publicAdminUrl string
param publicApiUrl string
param publicWebName string
param publicAdminName string
param adeRuntimeImage string = 'mcr.microsoft.com/azuredocs/containerapps-helloworld:latest'

@minLength(3)
@description('Email address that receives Azure Monitor production alerts through the shared action group.')
param alertOperatorEmail string

var normalizedName = toLower(replace(appName, '_', '-'))
var compactName = toLower(replace(replace(appName, '-', ''), '_', ''))
var uniqueSuffix = substring(uniqueString(resourceGroup().id, appName), 0, 8)

var acrName = take('acr${take(compactName, 39)}${uniqueSuffix}', 50)
var applicationStorageAccountName = take('st${take(compactName, 13)}${uniqueSuffix}', 24)
var privacyExportContainerName = 'privacy-exports'
var logAnalyticsName = take('${normalizedName}-law', 63)
var containerAppsEnvironmentName = take('${normalizedName}-cae', 60)
var apiAppName = take('${normalizedName}-api', 32)
var webAppName = take('${normalizedName}-web', 32)
var adminAppName = take('${normalizedName}-admin', 32)
var adeRuntimeAppName = take('${normalizedName}-runtime', 32)
var apiRegistryIdentityName = take('${normalizedName}-api-acr-pull', 128)
var webRegistryIdentityName = take('${normalizedName}-web-acr-pull', 128)
var adminRegistryIdentityName = take('${normalizedName}-admin-acr-pull', 128)
var acrPullRoleDefinitionId = '7f951dda-4ed3-4680-a7ca-43fe172d538d'
var postgresServerHost = split(postgresServerFqdn, ':')[0]
var databaseUrl = 'postgresql://${uriComponent(postgresRuntimeLogin)}:${uriComponent(postgresRuntimePassword)}@${postgresServerHost}:5432/${uriComponent(postgresDatabaseName)}?sslmode=require'

var tags = {
  app: appName
  environment: environmentName
}


var apiSecrets = [
  {
    name: 'database-url'
    value: databaseUrl
  }
]

resource acr 'Microsoft.ContainerRegistry/registries@2023-11-01-preview' = {
  name: acrName
  location: location
  sku: {
    name: 'Basic'
  }
  tags: tags
  properties: {
    adminUserEnabled: false
  }
}
resource apiRegistryIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: apiRegistryIdentityName
  location: location
  tags: tags
}

resource webRegistryIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: webRegistryIdentityName
  location: location
  tags: tags
}

resource adminRegistryIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: adminRegistryIdentityName
  location: location
  tags: tags
}

resource apiRegistryAcrPull 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(acr.id, apiRegistryIdentity.id, acrPullRoleDefinitionId)
  scope: acr
  properties: {
    principalId: apiRegistryIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', acrPullRoleDefinitionId)
  }
}

module applicationStorage './application-storage.bicep' = {
  name: take('application-storage-${uniqueSuffix}', 64)
  params: {
    location: location
    storageAccountName: applicationStorageAccountName
    tags: tags
    apiIdentityPrincipalId: apiRegistryIdentity.properties.principalId
  }
}

resource webRegistryAcrPull 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(acr.id, webRegistryIdentity.id, acrPullRoleDefinitionId)
  scope: acr
  properties: {
    principalId: webRegistryIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', acrPullRoleDefinitionId)
  }
}

resource adminRegistryAcrPull 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(acr.id, adminRegistryIdentity.id, acrPullRoleDefinitionId)
  scope: acr
  properties: {
    principalId: adminRegistryIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', acrPullRoleDefinitionId)
  }
}


resource logAnalytics 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: logAnalyticsName
  location: location
  tags: tags
  properties: {
    sku: {
      name: 'PerGB2018'
    }
    retentionInDays: 30
  }
}

resource containerAppsEnvironment 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: containerAppsEnvironmentName
  location: location
  tags: tags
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

resource apiApp 'Microsoft.App/containerApps@2024-03-01' = {
  name: apiAppName
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${apiRegistryIdentity.id}': {}
    }
  }
  properties: {
    managedEnvironmentId: containerAppsEnvironment.id
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: true
        targetPort: 8787
        transport: 'auto'
      }
      registries: [
        {
          server: acr.properties.loginServer
          identity: apiRegistryIdentity.id
        }
      ]
      secrets: apiSecrets
    }
    template: {
      containers: [
        {
          name: 'api'
          image: apiImage
          resources: {
            cpu: json('0.5')
            memory: '1Gi'
          }
          env: [
            {
              name: 'AZURE_STORAGE_ACCOUNT_URL'
              value: applicationStorage.outputs.blobEndpoint
            }
            {
              name: 'AZURE_STORAGE_MANAGED_IDENTITY_CLIENT_ID'
              value: apiRegistryIdentity.properties.clientId
            }
            {
              name: 'AZURE_PRIVACY_EXPORT_STORAGE_CONTAINER'
              value: privacyExportContainerName
            }
            {
              name: 'INTERNAL_ADE_URL'
              value: 'http://${adeRuntimeAppName}'
            }
          ]
          probes: enableContainerAppProbes ? [
            {
              type: 'Liveness'
              httpGet: {
                path: '/health'
                port: 8787
              }
              initialDelaySeconds: 30
              periodSeconds: 30
              timeoutSeconds: 5
              failureThreshold: 3
            }
            {
              type: 'Readiness'
              httpGet: {
                path: '/ready'
                port: 8787
              }
              initialDelaySeconds: 10
              periodSeconds: 10
              timeoutSeconds: 5
              failureThreshold: 3
              successThreshold: 1
            }
          ] : []
        }
      ]
      scale: {
        minReplicas: 1
        maxReplicas: 2
      }
    }
  }
  dependsOn: [
    apiRegistryAcrPull
  ]
}

resource webApp 'Microsoft.App/containerApps@2024-03-01' = {
  name: webAppName
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${webRegistryIdentity.id}': {}
    }
  }
  properties: {
    managedEnvironmentId: containerAppsEnvironment.id
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: true
        targetPort: 3100
        transport: 'auto'
      }
      registries: [
        {
          server: acr.properties.loginServer
          identity: webRegistryIdentity.id
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'web'
          image: webImage
          env: [
            {
              name: 'NEXT_PUBLIC_APP_URL'
              value: publicWebUrl
            }
            {
              name: 'NEXT_PUBLIC_ADMIN_APP_URL'
              value: publicAdminUrl
            }
            {
              name: 'NEXT_PUBLIC_API_URL'
              value: publicApiUrl
            }
            {
              name: 'NEXT_PUBLIC_APP_NAME'
              value: publicWebName
            }
          ]
          resources: {
            cpu: json('0.5')
            memory: '1Gi'
          }
          probes: enableContainerAppProbes ? [
            {
              type: 'Liveness'
              httpGet: {
                path: '/health'
                port: 3100
              }
              initialDelaySeconds: 15
              periodSeconds: 30
              timeoutSeconds: 5
              failureThreshold: 3
            }
            {
              type: 'Readiness'
              httpGet: {
                path: '/ready'
                port: 3100
              }
              initialDelaySeconds: 5
              periodSeconds: 10
              timeoutSeconds: 5
              failureThreshold: 3
              successThreshold: 1
            }
          ] : []
        }
      ]
      scale: {
        minReplicas: 1
        maxReplicas: 2
      }
    }
  }
  dependsOn: [
    webRegistryAcrPull
  ]
}

resource adminApp 'Microsoft.App/containerApps@2024-03-01' = {
  name: adminAppName
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${adminRegistryIdentity.id}': {}
    }
  }
  properties: {
    managedEnvironmentId: containerAppsEnvironment.id
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: true
        targetPort: 3101
        transport: 'auto'
      }
      registries: [
        {
          server: acr.properties.loginServer
          identity: adminRegistryIdentity.id
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'admin'
          image: adminImage
          env: [
            {
              name: 'NEXT_PUBLIC_APP_URL'
              value: publicAdminUrl
            }
            {
              name: 'NEXT_PUBLIC_MAIN_APP_URL'
              value: publicWebUrl
            }
            {
              name: 'NEXT_PUBLIC_API_URL'
              value: publicApiUrl
            }
            {
              name: 'NEXT_PUBLIC_APP_NAME'
              value: publicAdminName
            }
          ]
          resources: {
            cpu: json('0.5')
            memory: '1Gi'
          }
          probes: enableContainerAppProbes ? [
            {
              type: 'Liveness'
              httpGet: {
                path: '/health'
                port: 3101
              }
              initialDelaySeconds: 15
              periodSeconds: 30
              timeoutSeconds: 5
              failureThreshold: 3
            }
            {
              type: 'Readiness'
              httpGet: {
                path: '/ready'
                port: 3101
              }
              initialDelaySeconds: 5
              periodSeconds: 10
              timeoutSeconds: 5
              failureThreshold: 3
              successThreshold: 1
            }
          ] : []
        }
      ]
      scale: {
        minReplicas: 1
        maxReplicas: 2
      }
    }
  }
  dependsOn: [
    adminRegistryAcrPull
  ]
}

var monitoredContainerApps = [
  {
    name: apiApp.name
    id: apiApp.id
    displayName: 'API'
  }
  {
    name: webApp.name
    id: webApp.id
    displayName: 'Web'
  }
  {
    name: adminApp.name
    id: adminApp.id
    displayName: 'Admin'
  }
]

resource productionActionGroup 'Microsoft.Insights/actionGroups@2023-01-01' = {
  name: take('${normalizedName}-production-operators', 260)
  location: 'global'
  tags: tags
  properties: {
    groupShortName: take('${compactName}-ops', 12)
    enabled: true
    emailReceivers: [
      {
        name: 'Production operator'
        emailAddress: alertOperatorEmail
        useCommonAlertSchema: true
      }
    ]
  }
}

resource zeroReplicaAlerts 'Microsoft.Insights/metricAlerts@2018-03-01' = [for app in monitoredContainerApps: {
  name: take('${app.name}-zero-replicas', 260)
  location: 'global'
  tags: tags
  properties: {
    description: '${app.displayName} Container App has averaged fewer than one replica for five minutes.'
    severity: 1
    enabled: true
    scopes: [app.id]
    evaluationFrequency: 'PT1M'
    windowSize: 'PT5M'
    autoMitigate: true
    targetResourceType: 'Microsoft.App/containerApps'
    targetResourceRegion: location
    criteria: {
      'odata.type': 'Microsoft.Azure.Monitor.SingleResourceMultipleMetricCriteria'
      allOf: [
        {
          criterionType: 'StaticThresholdCriterion'
          name: 'ZeroReplicas'
          metricName: 'Replicas'
          metricNamespace: 'Microsoft.App/containerApps'
          operator: 'LessThan'
          threshold: 1
          timeAggregation: 'Average'
          skipMetricValidation: false
        }
      ]
    }
    actions: [
      {
        actionGroupId: productionActionGroup.id
      }
    ]
  }
}]

resource elevatedFiveHundredAlerts 'Microsoft.Insights/metricAlerts@2018-03-01' = [for app in monitoredContainerApps: {
  name: take('${app.name}-elevated-http-5xx', 260)
  location: 'global'
  tags: tags
  properties: {
    description: '${app.displayName} Container App served more than 10 HTTP 5xx responses in five minutes.'
    severity: 2
    enabled: true
    scopes: [app.id]
    evaluationFrequency: 'PT1M'
    windowSize: 'PT5M'
    autoMitigate: true
    targetResourceType: 'Microsoft.App/containerApps'
    targetResourceRegion: location
    criteria: {
      'odata.type': 'Microsoft.Azure.Monitor.SingleResourceMultipleMetricCriteria'
      allOf: [
        {
          criterionType: 'StaticThresholdCriterion'
          name: 'ElevatedHttp5xx'
          metricName: 'Requests'
          metricNamespace: 'Microsoft.App/containerApps'
          operator: 'GreaterThan'
          threshold: 10
          timeAggregation: 'Total'
          dimensions: [
            {
              name: 'statusCodeCategory'
              operator: 'Include'
              values: ['5xx']
            }
          ]
          skipMetricValidation: false
        }
      ]
    }
    actions: [
      {
        actionGroupId: productionActionGroup.id
      }
    ]
  }
}]

resource adeRuntimeApp 'Microsoft.App/containerApps@2024-03-01' = {
  name: adeRuntimeAppName
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${apiRegistryIdentity.id}': {}
    }
  }
  properties: {
    managedEnvironmentId: containerAppsEnvironment.id
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: false
        targetPort: 4319
        transport: 'auto'
      }
      registries: [
        {
          server: acr.properties.loginServer
          identity: apiRegistryIdentity.id
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'ade-runtime'
          image: adeRuntimeImage
          resources: {
            cpu: json('1.0')
            memory: '2Gi'
          }
          env: [
            {
              name: 'NODE_ENV'
              value: 'production'
            }
            {
              name: 'ADE_RUNTIME_HOST'
              value: '0.0.0.0'
            }
            {
              name: 'ADE_RUNTIME_PORT'
              value: '4319'
            }
            {
              name: 'ADE_TRUST_PROXY'
              value: 'true'
            }
            {
              name: 'ADE_STATE_DIR'
              value: '/data/ade-state'
            }
          ]
        }
      ]
      scale: {
        minReplicas: 1
        maxReplicas: 1
      }
    }
  }
  dependsOn: [
    apiRegistryAcrPull
  ]
}

output acrName string = acr.name
output acrLoginServer string = acr.properties.loginServer
output apiAppName string = apiApp.name
output webAppName string = webApp.name
output adminAppName string = adminApp.name
output adeRuntimeAppName string = adeRuntimeApp.name
output applicationStorageAccountName string = applicationStorage.outputs.accountName
output privacyExportStorageAccountName string = applicationStorage.outputs.accountName
output privacyExportStorageContainerName string = applicationStorage.outputs.privacyExportContainerName
output apiManagedIdentityClientId string = apiRegistryIdentity.properties.clientId
output apiFqdn string = apiApp.properties.configuration.ingress.fqdn
output webFqdn string = webApp.properties.configuration.ingress.fqdn
output adminFqdn string = adminApp.properties.configuration.ingress.fqdn
