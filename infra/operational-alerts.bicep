targetScope = 'resourceGroup'
param appName string
param location string = resourceGroup().location
param enabled bool = true

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' existing = {
  name: take('${toLower(appName)}-law', 63)
}
resource operators 'Microsoft.Insights/actionGroups@2023-01-01' existing = {
  name: take('${toLower(appName)}-production-operators', 260)
}

// A single latest health result prevents an already recovered backlog from keeping the alert open.
// A missing result also alerts: a broken scheduler must not silently disable monitoring.
resource health 'Microsoft.Insights/scheduledQueryRules@2023-12-01' = {
  name: '${appName}-operational-health'
  location: location
  kind: 'LogAlert'
  properties: {
    displayName: '${appName}: billing and background operations'
    description: 'A backlog requires operator recovery, or no operational health check arrived in 20 minutes. Inspect the counts in the latest platform.operational_health log and the billing recovery runbook.'
    enabled: enabled
    severity: 2
    evaluationFrequency: 'PT5M'
    windowSize: 'PT30M'
    autoMitigate: true
    skipQueryValidation: false
    scopes: [logs.id]
    actions: { actionGroups: [operators.id] }
    criteria: {
      allOf: [{
        query: replace('''
ContainerAppConsoleLogs_CL
| where ContainerAppName_s == '__API_APP__'
| extend record = parse_json(Log_s)
| where tostring(record.event) == 'platform.operational_health'
| summarize arg_max(TimeGenerated, record)
| where isnull(TimeGenerated) or TimeGenerated < ago(20m) or tobool(record.healthy) != true
''', '__API_APP__', '${appName}-api')
        operator: 'GreaterThan'
        threshold: 0
        timeAggregation: 'Count'
        failingPeriods: { numberOfEvaluationPeriods: 1, minFailingPeriodsToAlert: 1 }
      }]
    }
  }
}
