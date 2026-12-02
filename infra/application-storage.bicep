targetScope = 'resourceGroup'

@description('Azure region for the application storage account.')
param location string

@minLength(3)
@maxLength(24)
@description('Globally unique application storage account name.')
param storageAccountName string

@description('Whether account-key authorization remains enabled during a staged application cutover.')
param allowSharedKeyAccess bool = false

@description('Common application and environment resource tags.')
param tags object

@description('Principal ID of the API managed identity granted Blob data access.')
param apiIdentityPrincipalId string

var privacyExportContainerName = 'privacy-exports'
var storageBlobDataContributorRoleDefinitionId = 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'

resource applicationStorage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: storageAccountName
  location: location
  tags: union(tags, { purpose: 'application-data' })
  kind: 'StorageV2'
  sku: {
    name: 'Standard_LRS'
  }
  properties: {
    accessTier: 'Hot'
    allowBlobPublicAccess: false
    allowSharedKeyAccess: allowSharedKeyAccess
    minimumTlsVersion: 'TLS1_2'
    publicNetworkAccess: 'Enabled'
    supportsHttpsTrafficOnly: true
  }
}

resource applicationBlobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: applicationStorage
  name: 'default'
  properties: {}
}

resource privacyExportContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: applicationBlobService
  name: privacyExportContainerName
  properties: {
    publicAccess: 'None'
  }
}


resource apiStorageBlobDataContributor 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(applicationStorage.id, apiIdentityPrincipalId, storageBlobDataContributorRoleDefinitionId)
  scope: applicationStorage
  properties: {
    principalId: apiIdentityPrincipalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', storageBlobDataContributorRoleDefinitionId)
  }
}

output accountName string = applicationStorage.name
output blobEndpoint string = applicationStorage.properties.primaryEndpoints.blob
output privacyExportContainerName string = privacyExportContainerName
