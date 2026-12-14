import client from './client'

export const getProfile = () => client.get('/investor/profile')
export const saveProfile = (questionnaire) => client.post('/investor/profile', questionnaire)
export const updateProfile = (patch) => client.patch('/investor/profile', patch)
export const deleteProfile = () => client.delete('/investor/profile')

export const addGoal = (goal) => client.post('/investor/goals', goal)
export const listGoals = (includeArchived = false) =>
  client.get('/investor/goals', { params: includeArchived ? { include_archived: true } : undefined })
export const updateGoal = (goalId, patch) => client.patch(`/investor/goals/${goalId}`, patch)
export const deleteGoal = (goalId, hard = false) =>
  client.delete(`/investor/goals/${goalId}`, { params: hard ? { hard: true } : undefined })
export const setPrimaryGoal = (goalId) => client.post(`/investor/goals/${goalId}/primary`)

export const listContributions = (goalId) => client.get(`/investor/goals/${goalId}/contributions`)
export const addContribution = (goalId, payload) =>
  client.post(`/investor/goals/${goalId}/contributions`, payload)
export const deleteContribution = (contributionId) =>
  client.delete(`/investor/contributions/${contributionId}`)
