
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import { supabase } from '../lib/supabase'

interface ImprovementActionsPageProps {
  organizationId: string
  userId: string
  canManageOrganization: boolean
}

interface ImprovementAction {
  id: string
  organization_id: string
  title: string
  description: string
  origin: string
  origin_other_detail: string | null
  priority: string
  status: string
  created_at: string
  target_date: string | null
  completed_at: string | null
  notes: string | null
  updated_at: string
  version: number
}

interface OrganizationControl {
  id: string
  control_id: string
  responsible_user_id: string | null
}

interface Control {
  id: string
  code: string
  name: string
}

interface ActionControlDetails {
  id: string
  code: string
  name: string
  responsibleName: string | null
  responsibleUserId: string | null
}

interface EnrichedAction extends ImprovementAction {
  controls: ActionControlDetails[]
}

interface ActionsRpcResponse {
  actions: Array<ImprovementAction & { controls?: Array<{ id: string; code: string; name: string; responsibleUserId: string | null; responsibleName: string | null }> }>
  pagination: { page: number; page_size: number; total: number; total_pages: number; has_next: boolean; has_previous: boolean }
  indicators: { total: number; pending: number; in_progress: number; completed: number; overdue: number; without_responsible: number }
  charts: {
    period: string
    status: Array<{ status: string; total: number }>
    priority: Array<{ priority: string; total: number }>
    monthly: Array<{ period: string; created: number; completed: number }>
  }
}

interface NewActionForm {
  title: string
  description: string
  origin: string
  originOtherDetail: string
  priority: string
  targetDate: string
  notes: string
}

const initialForm: NewActionForm = {
  title: '',
  description: '',
  origin: '',
  originOtherDetail: '',
  priority: 'Media',
  targetDate: '',
  notes: '',
}

const origins = [
  'Evaluación de un control de la SOA',
  'Auditoría',
  'Análisis de riesgos',
  'Incidente de seguridad',
  'Mejora interna',
  'Otro',
]

function formatDate(value: string | null) {
  if (!value) return 'Sin fecha'

  const [year, month, day] = value.split('-')
  return `${day}/${month}/${year}`
}

function getMadridToday(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Madrid',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())

  const year = parts.find((part) => part.type === 'year')?.value
  const month = parts.find((part) => part.type === 'month')?.value
  const day = parts.find((part) => part.type === 'day')?.value

  return `${year}-${month}-${day}`
}

function getDeadlineLabel(action: ImprovementAction) {
  if (action.status === 'Completada') return 'Completada'
  if (!action.target_date) return 'Sin fecha objetivo'

  return action.target_date < getMadridToday()
    ? 'Fuera de plazo'
    : 'En plazo'
}

function extractNewVersion(data: unknown, fallback: number): number {
  if (Array.isArray(data) && data.length > 0) {
    const row = data[0] as { new_version?: number }
    return typeof row.new_version === 'number' ? row.new_version : fallback
  }

  if (data && typeof data === 'object' && 'new_version' in data) {
    const value = (data as { new_version?: unknown }).new_version
    return typeof value === 'number' ? value : fallback
  }

  return fallback
}

function ImprovementActionsPage({
  organizationId,
  userId,
  canManageOrganization,
}: ImprovementActionsPageProps) {
  const [actions, setActions] = useState<EnrichedAction[]>([])
  const [searchText, setSearchText] = useState('')
  const [statusFilter, setStatusFilter] = useState('Todos')
  const [priorityFilter, setPriorityFilter] = useState('Todas')
  const [originFilter, setOriginFilter] = useState('Todos')
  const [controlFilter, setControlFilter] = useState('Todos')
  const [targetDateFrom, setTargetDateFrom] = useState('')
  const [targetDateTo, setTargetDateTo] = useState('')
  const [deadlineFilter, setDeadlineFilter] = useState('Todos')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [chartPeriod, setChartPeriod] = useState<'30_days' | '6_months' | '12_months' | 'all'>('12_months')
  const [pagination, setPagination] = useState<ActionsRpcResponse['pagination']>({ page: 1, page_size: 20, total: 0, total_pages: 0, has_next: false, has_previous: false })
  const [indicators, setIndicators] = useState<ActionsRpcResponse['indicators']>({ total: 0, pending: 0, in_progress: 0, completed: 0, overdue: 0, without_responsible: 0 })
  const [charts, setCharts] = useState<ActionsRpcResponse['charts']>({ period: '12_months', status: [], priority: [], monthly: [] })
  const [organizationControls, setOrganizationControls] =
    useState<OrganizationControl[]>([])
  const [catalogControls, setCatalogControls] = useState<Control[]>([])

  const [loading, setLoading] = useState(true)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [showCreateForm, setShowCreateForm] = useState(false)
  const [form, setForm] = useState<NewActionForm>(initialForm)
  const [selectedControlIds, setSelectedControlIds] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)
  const [selectedActionId, setSelectedActionId] = useState<string | null>(null)
  const [isEditing, setIsEditing] = useState(false)
  const [editForm, setEditForm] = useState<NewActionForm>(initialForm)
  const [editControlIds, setEditControlIds] = useState<string[]>([])
  const [editStatus, setEditStatus] = useState('Pendiente')
  const [editError, setEditError] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const idempotencyKey = useRef<string | null>(null)

  const normalizedSearchText = searchText.trim()
  const filteredActions = actions

  const loadActions = useCallback(async () => {
    try {
      setLoading(true)
      setErrorMessage(null)

      // Los controles completos se cargan aparte para mantener el selector
      // disponible incluso cuando una página no contiene todos los controles.
      const { data: organizationControlData, error: organizationControlError } =
        await supabase
          .from('organization_controls')
          .select('id, control_id, responsible_user_id')
          .eq('organization_id', organizationId)

      if (organizationControlError) throw organizationControlError
      const organizationControlList = (organizationControlData ?? []) as OrganizationControl[]
      setOrganizationControls(organizationControlList)

      const controlIds = [...new Set(organizationControlList.map((control) => control.control_id))]
      let catalogControlList: Control[] = []
      if (controlIds.length > 0) {
        const { data: controlData, error: controlError } = await supabase
          .from('controls')
          .select('id, code, name')
          .in('id', controlIds)
        if (controlError) throw controlError
        catalogControlList = (controlData ?? []) as Control[]
      }
      setCatalogControls(catalogControlList)

      const deadlineMap: Record<string, string | null> = {
        Todos: null,
        'Fuera de plazo': 'overdue',
        'En plazo': 'on_time',
        'Sin fecha objetivo': 'no_target_date',
        Completada: 'completed',
      }

      const { data, error } = await supabase.rpc('list_improvement_actions', {
        p_organization_id: organizationId,
        p_search: searchText.trim() || null,
        p_status: statusFilter === 'Todos' ? null : statusFilter,
        p_priority: priorityFilter === 'Todas' ? null : priorityFilter,
        p_origin: originFilter === 'Todos' ? null : originFilter,
        p_control_id: controlFilter === 'Todos' || controlFilter === 'Sin controles' ? null : controlFilter,
        p_without_controls: controlFilter === 'Sin controles',
        p_target_date_from: targetDateFrom || null,
        p_target_date_to: targetDateTo || null,
        p_deadline: deadlineMap[deadlineFilter],
        p_page: page,
        p_page_size: pageSize,
        p_chart_period: chartPeriod,
      })
      if (error) throw error

      const result = (Array.isArray(data) ? data[0] : data) as ActionsRpcResponse | null
      if (!result) throw new Error('La RPC no devolvió datos.')

      const enrichedActions: EnrichedAction[] = (result.actions ?? []).map((action) => ({
        ...action,
        controls: (action.controls ?? []).map((control) => ({
          id: control.id,
          code: control.code,
          name: control.name,
          responsibleName: control.responsibleName ?? null,
          responsibleUserId: control.responsibleUserId ?? null,
        })),
      }))

      setActions(enrichedActions)
      setPagination(result.pagination)
      setIndicators(result.indicators)
      setCharts(result.charts)
    } catch (error) {
      console.error('Error al cargar las acciones de mejora:', error)
      setActions([])
      setPagination({ page, page_size: pageSize, total: 0, total_pages: 0, has_next: false, has_previous: page > 1 })
      setErrorMessage(
        error instanceof Error
          ? `No se han podido cargar las acciones de mejora: ${error.message}`
          : 'No se han podido cargar las acciones de mejora. Comprueba tu conexión e inténtalo de nuevo.',
      )
    } finally {
      setLoading(false)
    }
  }, [organizationId, searchText, statusFilter, priorityFilter, originFilter, controlFilter, targetDateFrom, targetDateTo, deadlineFilter, page, pageSize, chartPeriod])

  useEffect(() => {
    queueMicrotask(() => {
      void loadActions()
    })
  }, [loadActions])

  const handleRefresh = () => {
    setLoading(true)
    setErrorMessage(null)
    setSuccessMessage(null)
    void loadActions()
  }

  const allAvailableControls = organizationControls
    .map((organizationControl) => {
      const catalogControl = catalogControls.find(
        (control) => control.id === organizationControl.control_id,
      )
      if (!catalogControl) return null

      return {
        id: organizationControl.id,
        code: catalogControl.code,
        name: catalogControl.name,
      }
    })
    .filter(
      (control): control is { id: string; code: string; name: string } =>
        control !== null,
    )
    .sort((a, b) => a.code.localeCompare(b.code))

  // Los usuarios estándar pueden ver todos los controles de la organización.
  // La validación de creación exige que al menos uno sea de su responsabilidad.
  const availableControls = allAvailableControls

  const handleFormChange = (
    field: keyof NewActionForm,
    value: string,
  ) => {
    setForm((current) => ({ ...current, [field]: value }))
  }

  const handleControlSelection = (controlId: string) => {
    setSelectedControlIds((current) =>
      current.includes(controlId)
        ? current.filter((id) => id !== controlId)
        : [...current, controlId],
    )
  }

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setFormError(null)
    setSuccessMessage(null)

    const title = form.title.trim()
    const description = form.description.trim()
    const originOtherDetail = form.originOtherDetail.trim()
    const notes = form.notes.trim()

    if (!title || title.length > 150) {
      setFormError('El título es obligatorio y no puede superar los 150 caracteres.')
      return
    }

    if (!description || description.length > 5000) {
      setFormError('La descripción es obligatoria y no puede superar los 5.000 caracteres.')
      return
    }

    if (!form.origin) {
      setFormError('Selecciona el origen de la acción.')
      return
    }

    if (form.origin === 'Otro' && !originOtherDetail) {
      setFormError('Debes especificar el origen cuando seleccionas «Otro».')
      return
    }

    if (originOtherDetail.length > 500 || notes.length > 5000) {
      setFormError('El detalle del origen admite 500 caracteres y las notas 5.000.')
      return
    }

    if (
      !canManageOrganization &&
      !selectedControlIds.some((controlId) =>
        organizationControls.some(
          (control) =>
            control.id === controlId &&
            control.responsible_user_id === userId,
        ),
      )
    ) {
      setFormError('Debes asociar al menos un control del que seas responsable.')
      return
    }

    setSaving(true)

    try {
      if (!idempotencyKey.current) {
        idempotencyKey.current = crypto.randomUUID()
      }

      const { error } = await supabase.rpc('create_improvement_action', {
        p_organization_id: organizationId,
        p_idempotency_key: idempotencyKey.current,
        p_title: title,
        p_description: description,
        p_origin: form.origin,
        p_origin_other_detail:
          form.origin === 'Otro' ? originOtherDetail : null,
        p_priority: form.priority,
        p_target_date: form.targetDate || null,
        p_notes: notes || null,
        p_organization_control_ids: selectedControlIds,
      })

      if (error) throw error

      idempotencyKey.current = null
      setForm(initialForm)
      setSelectedControlIds([])
      setShowCreateForm(false)
      setSuccessMessage('La acción de mejora se ha creado correctamente.')
      await loadActions()
    } catch (error) {
      console.error('Error al crear la acción de mejora:', error)
      setFormError(
        error instanceof Error
          ? error.message
          : 'No se ha podido crear la acción de mejora.',
      )
    } finally {
      setSaving(false)
    }
  }

  const handleCancelCreate = () => {
    setShowCreateForm(false)
    setForm(initialForm)
    setSelectedControlIds([])
    setFormError(null)
    idempotencyKey.current = null
  }

  const selectedAction =
    actions.find((action) => action.id === selectedActionId) ?? null

  const canEditSelectedAction = Boolean(
    selectedAction &&
      (canManageOrganization ||
        selectedAction.controls.some(
          (control) => control.responsibleUserId === userId,
        )),
  )

  const openActionDetail = (action: EnrichedAction) => {
    setSelectedActionId(action.id)
    setIsEditing(false)
    setEditError(null)
    setDeleteError(null)
  }

  const closeActionDetail = () => {
    if (
      isEditing &&
      !window.confirm('¿Quieres salir y descartar los cambios que no has guardado?')
    ) {
      return
    }

    setSelectedActionId(null)
    setIsEditing(false)
    setEditError(null)
    setDeleteError(null)
  }

  const startEditing = () => {
    if (!selectedAction || !canEditSelectedAction) return

    setEditStatus(selectedAction.status)
    setEditForm({
      title: selectedAction.title,
      description: selectedAction.description,
      origin: selectedAction.origin,
      originOtherDetail: selectedAction.origin_other_detail ?? '',
      priority: selectedAction.priority,
      targetDate: selectedAction.target_date ?? '',
      notes: selectedAction.notes ?? '',
    })
    setEditControlIds(selectedAction.controls.map((control) => control.id))
    setEditError(null)
    setIsEditing(true)
  }

  const handleEditChange = (
    field: keyof NewActionForm,
    value: string,
  ) => {
    setEditForm((current) => ({ ...current, [field]: value }))
  }

  const toggleEditControl = (controlId: string) => {
    setEditControlIds((current) =>
      current.includes(controlId)
        ? current.filter((id) => id !== controlId)
        : [...current, controlId],
    )
  }

  const handleSaveEdit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selectedAction || !canEditSelectedAction) return

    const title = editForm.title.trim()
    const description = editForm.description.trim()
    const otherDetail = editForm.originOtherDetail.trim()
    const notes = editForm.notes.trim()

    if (!title || title.length > 150) {
      setEditError('El título es obligatorio y no puede superar los 150 caracteres.')
      return
    }

    if (!description || description.length > 5000) {
      setEditError('La descripción es obligatoria y no puede superar los 5.000 caracteres.')
      return
    }

    if (!editForm.origin) {
      setEditError('Selecciona el origen de la acción.')
      return
    }

    if (editForm.origin === 'Otro' && !otherDetail) {
      setEditError('Debes especificar el origen cuando seleccionas «Otro».')
      return
    }

    if (otherDetail.length > 500 || notes.length > 5000) {
      setEditError('El detalle del origen admite 500 caracteres y las notas 5.000.')
      return
    }

    const statusChanged = editStatus !== selectedAction.status
    const completingOrReopening =
      statusChanged &&
      (editStatus === 'Completada' || selectedAction.status === 'Completada')

    if (completingOrReopening) {
      const confirmed = window.confirm(
        editStatus === 'Completada'
          ? '¿Confirmas que deseas completar esta acción de mejora?'
          : '¿Confirmas que deseas reabrir esta acción de mejora?',
      )
      if (!confirmed) return
    }

    setSaving(true)
    setEditError(null)

    try {
      const { data: updateData, error: updateError } = await supabase.rpc(
        'update_improvement_action',
        {
          p_organization_id: organizationId,
          p_action_id: selectedAction.id,
          p_expected_version: selectedAction.version,
          p_title: title,
          p_description: description,
          p_origin: editForm.origin,
          p_origin_other_detail:
            editForm.origin === 'Otro' ? otherDetail : null,
          p_priority: editForm.priority,
          p_status: editStatus,
          p_target_date: editForm.targetDate || null,
          p_notes: notes || null,
        },
      )

      if (updateError) throw updateError

      let currentVersion = extractNewVersion(
        updateData,
        selectedAction.version,
      )

      const previousIds = selectedAction.controls.map(
        (control) => control.id,
      )
      const idsToAdd = editControlIds.filter(
        (id) => !previousIds.includes(id),
      )
      const idsToRemove = previousIds.filter(
        (id) => !editControlIds.includes(id),
      )

      for (const controlId of idsToAdd) {
        const { data, error } = await supabase.rpc(
          'add_improvement_action_control',
          {
            p_organization_id: organizationId,
            p_action_id: selectedAction.id,
            p_organization_control_id: controlId,
            p_expected_version: currentVersion,
          },
        )

        if (error) throw error
        currentVersion = extractNewVersion(data, currentVersion)
      }

      for (const controlId of idsToRemove) {
        const { data, error } = await supabase.rpc(
          'remove_improvement_action_control',
          {
            p_organization_id: organizationId,
            p_action_id: selectedAction.id,
            p_organization_control_id: controlId,
            p_expected_version: currentVersion,
          },
        )

        if (error) throw error
        currentVersion = extractNewVersion(data, currentVersion)
      }

      setIsEditing(false)
      setSuccessMessage('La acción de mejora se ha actualizado correctamente.')
      await loadActions()
    } catch (error) {
      console.error('Error al actualizar la acción de mejora:', error)

      const message =
        error instanceof Error
          ? error.message
          : 'No se ha podido actualizar la acción.'

      const isConflict = /version|conflict|concurren/i.test(message)

      setEditError(
        isConflict
          ? 'La acción ha cambiado desde que abriste la edición. Tus cambios siguen en el formulario; actualiza los datos antes de volver a guardar.'
          : `${message}. Si alguna asociación ya se guardó, actualiza la vista para comprobar el estado real.`,
      )
    } finally {
      setSaving(false)
    }
  }

  const handleDeleteAction = async () => {
    if (!selectedAction || !canManageOrganization) return

    const confirmed = window.confirm(
      `¿Estás seguro de que deseas eliminar la acción «${selectedAction.title}»? Esta operación no se puede deshacer.`,
    )

    if (!confirmed) return

    setSaving(true)
    setDeleteError(null)
    setEditError(null)

    try {
      const { error } = await supabase.rpc('delete_improvement_action', {
        p_organization_id: organizationId,
        p_action_id: selectedAction.id,
        p_expected_version: selectedAction.version,
      })

      if (error) throw error

      setSelectedActionId(null)
      setIsEditing(false)
      setSuccessMessage('La acción de mejora se ha eliminado correctamente.')
      await loadActions()
    } catch (error) {
      console.error('Error al eliminar la acción de mejora:', error)

      const message =
        error instanceof Error
          ? error.message
          : 'No se ha podido eliminar la acción de mejora.'

      setDeleteError(
        /version|conflict|concurren/i.test(message)
          ? 'La acción ha cambiado desde que la abriste. Actualiza el listado y vuelve a intentarlo.'
          : message,
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="improvement-actions-page">
      <section className="panel">
        <div className="panel-heading">
          <div>
            <h3>Acciones de mejora</h3>
            <p>Seguimiento de las acciones de mejora de la organización.</p>
          </div>

          <div className="improvement-actions-toolbar">
            <button
              className="secondary-button"
              type="button"
              onClick={handleRefresh}
              disabled={loading || saving}
            >
              Actualizar
            </button>

            <button
              className="primary-button"
              type="button"
              onClick={() => {
                setFormError(null)
                setSuccessMessage(null)
                setShowCreateForm(true)
              }}
              disabled={loading || saving}
            >
              + Nueva acción
            </button>
          </div>
        </div>


        {successMessage && (
          <div className="improvement-actions-success" role="status">
            {successMessage}
          </div>
        )}

        {selectedAction && (
          <section className="improvement-action-detail-section">
            <div className="improvement-action-detail-heading">
              <div>
                <span className="improvement-action-detail-eyebrow">
                  DETALLE DE LA ACCIÓN
                </span>
                <h3>{selectedAction.title}</h3>
                <p>Consulta y gestión de la acción de mejora.</p>
              </div>

              <div className="improvement-action-detail-actions">
                {canEditSelectedAction && !isEditing && (
                  <button
                    className="primary-button"
                    type="button"
                    onClick={startEditing}
                  >
                    Editar acción
                  </button>
                )}

                {canManageOrganization && !isEditing && (
                  <button
                    className="improvement-action-delete-button"
                    type="button"
                    onClick={handleDeleteAction}
                    disabled={saving}
                  >
                    {saving ? 'Eliminando...' : 'Eliminar acción'}
                  </button>
                )}

                <button
                  className="secondary-button"
                  type="button"
                  onClick={closeActionDetail}
                  disabled={saving}
                >
                  Volver al listado
                </button>
              </div>
            </div>

            {deleteError && (
              <div className="improvement-action-form-error" role="alert">
                {deleteError}
              </div>
            )}

            {isEditing ? (
              <form
                className="improvement-action-edit-form"
                onSubmit={handleSaveEdit}
              >
                <div className="improvement-action-detail-grid">
                  <section className="improvement-action-detail-card">
                    <h4>General</h4>

                    <label className="improvement-action-field">
                      <span>Título *</span>
                      <input
                        value={editForm.title}
                        maxLength={150}
                        required
                        onChange={(event) =>
                          handleEditChange('title', event.target.value)
                        }
                      />
                    </label>

                    <label className="improvement-action-field">
                      <span>Descripción *</span>
                      <textarea
                        value={editForm.description}
                        maxLength={5000}
                        rows={4}
                        required
                        onChange={(event) =>
                          handleEditChange('description', event.target.value)
                        }
                      />
                    </label>

                    <label className="improvement-action-field">
                      <span>Origen *</span>
                      <select
                        value={editForm.origin}
                        onChange={(event) =>
                          handleEditChange('origin', event.target.value)
                        }
                      >
                        {origins.map((origin) => (
                          <option key={origin} value={origin}>
                            {origin}
                          </option>
                        ))}
                      </select>
                    </label>

                    {editForm.origin === 'Otro' && (
                      <label className="improvement-action-field">
                        <span>Detalle del origen *</span>
                        <input
                          value={editForm.originOtherDetail}
                          maxLength={500}
                          required
                          onChange={(event) =>
                            handleEditChange(
                              'originOtherDetail',
                              event.target.value,
                            )
                          }
                        />
                      </label>
                    )}

                    <label className="improvement-action-field">
                      <span>Prioridad *</span>
                      <select
                        value={editForm.priority}
                        onChange={(event) =>
                          handleEditChange('priority', event.target.value)
                        }
                      >
                        <option>Alta</option>
                        <option>Media</option>
                        <option>Baja</option>
                      </select>
                    </label>
                  </section>

                  <section className="improvement-action-detail-card">
                    <h4>Seguimiento</h4>

                    <label className="improvement-action-field">
                      <span>Estado *</span>
                      <select
                        value={editStatus}
                        onChange={(event) => setEditStatus(event.target.value)}
                      >
                        <option>Pendiente</option>
                        <option>En curso</option>
                        <option>Completada</option>
                      </select>
                    </label>

                    <label className="improvement-action-field">
                      <span>Fecha objetivo</span>
                      <input
                        type="date"
                        value={editForm.targetDate}
                        onChange={(event) =>
                          handleEditChange('targetDate', event.target.value)
                        }
                      />
                    </label>

                    <div className="improvement-action-readonly-row">
                      <span>Creada</span>
                      <strong>
                        {new Date(selectedAction.created_at).toLocaleString('es-ES')}
                      </strong>
                    </div>

                    <div className="improvement-action-readonly-row">
                      <span>Completada</span>
                      <strong>
                        {selectedAction.completed_at
                          ? new Date(selectedAction.completed_at).toLocaleString('es-ES')
                          : 'No completada'}
                      </strong>
                    </div>

                    <label className="improvement-action-field">
                      <span>Notas</span>
                      <textarea
                        value={editForm.notes}
                        maxLength={5000}
                        rows={4}
                        onChange={(event) =>
                          handleEditChange('notes', event.target.value)
                        }
                      />
                    </label>
                  </section>
                </div>

                <section className="improvement-action-detail-card">
                  <h4>Responsables y controles</h4>
                  <p className="improvement-action-detail-help">
                    La responsabilidad se hereda de los controles vinculados.
                    No se asigna manualmente a la acción.
                  </p>

                  <div className="improvement-action-control-list">
                    {allAvailableControls.map((control) => (
                      <label
                        className="improvement-action-control-option"
                        key={control.id}
                      >
                        <input
                          type="checkbox"
                          checked={editControlIds.includes(control.id)}
                          onChange={() => toggleEditControl(control.id)}
                        />
                        <span>
                          <strong>{control.code}</strong> — {control.name}
                        </span>
                      </label>
                    ))}
                  </div>

                  {editControlIds.length === 0 && (
                    <p className="improvement-action-no-controls">
                      Esta acción quedará sin controles asociados.
                    </p>
                  )}
                </section>

                <section className="improvement-action-detail-card improvement-action-documents-pending">
                  <h4>Documentos</h4>
                  <p>
                    La asociación de documentos estará disponible cuando se
                    implemente el repositorio documental central.
                  </p>
                </section>

                {editError && (
                  <div className="improvement-action-form-error" role="alert">
                    {editError}
                  </div>
                )}

                <div className="improvement-action-form-buttons">
                  <button
                    className="secondary-button"
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      if (window.confirm('¿Descartar los cambios que no has guardado?')) {
                        setIsEditing(false)
                        setEditError(null)
                      }
                    }}
                  >
                    Cancelar edición
                  </button>

                  <button
                    className="primary-button"
                    type="submit"
                    disabled={saving}
                  >
                    {saving ? 'Guardando...' : 'Guardar cambios'}
                  </button>
                </div>
              </form>
            ) : (
              <div className="improvement-action-detail-content">
                <div className="improvement-action-detail-grid">
                  <section className="improvement-action-detail-card">
                    <h4>General</h4>

                    <div className="improvement-action-readonly-row">
                      <span>Título</span>
                      <strong>{selectedAction.title}</strong>
                    </div>

                    <div className="improvement-action-readonly-row">
                      <span>Descripción</span>
                      <p>{selectedAction.description}</p>
                    </div>

                    <div className="improvement-action-readonly-row">
                      <span>Origen</span>
                      <strong>
                        {selectedAction.origin === 'Otro'
                          ? `Otro: ${selectedAction.origin_other_detail ?? ''}`
                          : selectedAction.origin}
                      </strong>
                    </div>

                    <div className="improvement-action-readonly-row">
                      <span>Prioridad</span>
                      <strong>{selectedAction.priority}</strong>
                    </div>

                    <div className="improvement-action-readonly-row">
                      <span>Estado</span>
                      <strong>{selectedAction.status}</strong>
                    </div>
                  </section>

                  <section className="improvement-action-detail-card">
                    <h4>Seguimiento</h4>

                    <div className="improvement-action-readonly-row">
                      <span>Fecha de creación</span>
                      <strong>
                        {new Date(selectedAction.created_at).toLocaleString('es-ES')}
                      </strong>
                    </div>

                    <div className="improvement-action-readonly-row">
                      <span>Fecha objetivo</span>
                      <strong>{formatDate(selectedAction.target_date)}</strong>
                    </div>

                    <div className="improvement-action-readonly-row">
                      <span>Vencimiento</span>
                      <strong>{getDeadlineLabel(selectedAction)}</strong>
                    </div>

                    <div className="improvement-action-readonly-row">
                      <span>Fecha de finalización</span>
                      <strong>
                        {selectedAction.completed_at
                          ? new Date(selectedAction.completed_at).toLocaleString('es-ES')
                          : '—'}
                      </strong>
                    </div>

                    <div className="improvement-action-readonly-row">
                      <span>Notas</span>
                      <p>{selectedAction.notes || 'Sin notas'}</p>
                    </div>

                    <div className="improvement-action-readonly-row">
                      <span>Última modificación</span>
                      <strong>
                        {new Date(selectedAction.updated_at).toLocaleString('es-ES')}
                      </strong>
                    </div>
                  </section>
                </div>

                <section className="improvement-action-detail-card">
                  <h4>Responsables y controles</h4>

                  {selectedAction.controls.length ? (
                    <div className="improvement-action-linked-controls">
                      {selectedAction.controls.map((control) => (
                        <div
                          className="improvement-action-linked-control"
                          key={control.id}
                        >
                          <strong>{control.code}</strong>
                          <span>{control.name}</span>
                          <small>
                            Responsable: {control.responsibleName ?? 'Sin responsable'}
                          </small>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="improvement-action-no-linked-controls">
                      Sin controles asociados ni responsables heredados.
                    </p>
                  )}
                </section>

                <section className="improvement-action-detail-card improvement-action-documents-pending">
                  <h4>Documentos</h4>
                  <p>
                    La asociación de documentos estará disponible cuando se
                    implemente el repositorio documental central.
                  </p>
                </section>
              </div>
            )}
          </section>
        )}

        {showCreateForm && (
          <section className="improvement-action-form-section">
            <div className="panel-heading">
              <div>
                <h3>Nueva acción de mejora</h3>
                <p>Completa los datos para registrar una nueva acción.</p>
              </div>
            </div>

            <form onSubmit={handleCreate}>
              <div className="improvement-action-form-grid">
                <label className="improvement-action-field">
                  <span>Título *</span>
                  <input
                    type="text"
                    value={form.title}
                    onChange={(event) =>
                      handleFormChange('title', event.target.value)
                    }
                    maxLength={150}
                    required
                    placeholder="Título de la acción"
                  />
                  <small>{form.title.length}/150 caracteres</small>
                </label>

                <label className="improvement-action-field">
                  <span>Prioridad *</span>
                  <select
                    value={form.priority}
                    onChange={(event) =>
                      handleFormChange('priority', event.target.value)
                    }
                    required
                  >
                    <option value="Alta">Alta</option>
                    <option value="Media">Media</option>
                    <option value="Baja">Baja</option>
                  </select>
                </label>

                <label className="improvement-action-field">
                  <span>Origen *</span>
                  <select
                    value={form.origin}
                    onChange={(event) =>
                      handleFormChange('origin', event.target.value)
                    }
                    required
                  >
                    <option value="">Selecciona un origen</option>
                    {origins.map((origin) => (
                      <option key={origin} value={origin}>
                        {origin}
                      </option>
                    ))}
                  </select>
                </label>

                {form.origin === 'Otro' && (
                  <label className="improvement-action-field">
                    <span>Especificar origen *</span>
                    <input
                      type="text"
                      value={form.originOtherDetail}
                      onChange={(event) =>
                        handleFormChange('originOtherDetail', event.target.value)
                      }
                      maxLength={500}
                      required
                      placeholder="Indica el origen de la acción"
                    />
                  </label>
                )}

                <label className="improvement-action-field">
                  <span>Fecha objetivo</span>
                  <input
                    type="date"
                    value={form.targetDate}
                    onChange={(event) =>
                      handleFormChange('targetDate', event.target.value)
                    }
                  />
                </label>

                <label className="improvement-action-field improvement-action-field-full">
                  <span>Descripción *</span>
                  <textarea
                    value={form.description}
                    onChange={(event) =>
                      handleFormChange('description', event.target.value)
                    }
                    maxLength={5000}
                    rows={4}
                    required
                    placeholder="Describe la acción de mejora..."
                  />
                  <small>{form.description.length}/5.000 caracteres</small>
                </label>

                <label className="improvement-action-field improvement-action-field-full">
                  <span>Notas</span>
                  <textarea
                    value={form.notes}
                    onChange={(event) =>
                      handleFormChange('notes', event.target.value)
                    }
                    maxLength={5000}
                    rows={3}
                    placeholder="Información adicional (opcional)"
                  />
                  <small>{form.notes.length}/5.000 caracteres</small>
                </label>
              </div>

              <div className="improvement-action-control-selector">
                <div>
                  <h4>Controles relacionados</h4>
                  <p>
                    {canManageOrganization
                      ? 'Puedes asociar controles de la organización. La asociación es opcional.'
                      : 'Debes seleccionar al menos un control del que seas responsable.'}
                  </p>
                </div>

                {availableControls.length === 0 ? (
                  <p className="improvement-action-no-controls">
                    {canManageOrganization
                      ? 'No hay controles disponibles para asociar.'
                      : 'No tienes controles asignados como responsable. No puedes crear una acción sin asociar al menos uno.'}
                  </p>
                ) : (
                  <div className="improvement-action-control-list">
                    {availableControls.map((control) => (
                      <label
                        className="improvement-action-control-option"
                        key={control.id}
                      >
                        <input
                          type="checkbox"
                          checked={selectedControlIds.includes(control.id)}
                          onChange={() => handleControlSelection(control.id)}
                        />
                        <span>
                          <strong>{control.code}</strong> — {control.name}
                        </span>
                      </label>
                    ))}
                  </div>
                )}

                <small>
                  {selectedControlIds.length} controles seleccionados
                </small>
              </div>

              {formError && (
                <div className="improvement-action-form-error" role="alert">
                  {formError}
                </div>
              )}

              <div className="improvement-action-form-buttons">
                <button
                  className="secondary-button"
                  type="button"
                  onClick={handleCancelCreate}
                  disabled={saving}
                >
                  Cancelar
                </button>

                <button
                  className="primary-button"
                  type="submit"
                  disabled={
                    saving ||
                    (!canManageOrganization &&
                      !selectedControlIds.some((controlId) =>
                        organizationControls.some(
                          (control) =>
                            control.id === controlId &&
                            control.responsible_user_id === userId,
                        ),
                      ))
                  }
                >
                  {saving ? 'Guardando...' : 'Crear acción'}
                </button>
              </div>
            </form>
          </section>
        )}

        {loading ? (
          <div className="controls-message">
            <div className="loading-spinner" />
            <p>Cargando acciones de mejora...</p>
          </div>
        ) : errorMessage ? (
          <div className="controls-message">
            <div className="empty-icon">!</div>
            <h3>No se han podido cargar las acciones</h3>
            <p>{errorMessage}</p>
            <button
              className="primary-button"
              type="button"
              onClick={handleRefresh}
            >
              Reintentar
            </button>
          </div>
        ) : selectedActionId ? null : pagination.total === 0 ? (
          <div className="controls-message">
            <div className="empty-icon">↗</div>
            <h3>No hay acciones de mejora</h3>
            <p>
              Todavía no existen acciones registradas en esta organización.
            </p>
          </div>
        ) : (
          <>
            <div className="improvement-actions-indicators" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: '10px', margin: '18px 0 16px' }}>
              {[
                ['Total', indicators.total],
                ['Pendientes', indicators.pending],
                ['En curso', indicators.in_progress],
                ['Completadas', indicators.completed],
                ['Fuera de plazo', indicators.overdue],
                ['Sin responsable', indicators.without_responsible],
              ].map(([label, value]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => {
                    if (label === 'Total') { setStatusFilter('Todos'); setDeadlineFilter('Todos'); setControlFilter('Todos') }
                    if (label === 'Pendientes') setStatusFilter('Pendiente')
                    if (label === 'En curso') setStatusFilter('En curso')
                    if (label === 'Completadas') setStatusFilter('Completada')
                    if (label === 'Fuera de plazo') setDeadlineFilter('Fuera de plazo')
                    if (label === 'Sin responsable') setControlFilter('Sin controles')
                    setPage(1)
                  }}
                  style={{ textAlign: 'left', cursor: 'pointer', border: '1px solid #e7e2d9', borderRadius: '11px', padding: '13px 15px', background: '#fff', color: '#343434', minHeight: '76px', boxShadow: '0 2px 7px rgba(35, 31, 25, 0.035)', transition: 'border-color 160ms ease, box-shadow 160ms ease' }}
                >
                  <div style={{ color: '#77736d', fontSize: '11px', marginBottom: '5px' }}>{label}</div>
                  <strong style={{ display: 'block', fontSize: '25px', lineHeight: 1.1, fontWeight: 700 }}>{value}</strong>
                </button>
              ))}
            </div>

            <div
              className="improvement-actions-charts"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                gap: '14px',
                margin: '18px 0',
                alignItems: 'stretch',
              }}
            >
              <section
                aria-label="Distribución por estado"
                style={{
                  border: '1px solid #e7e2d9',
                  borderRadius: '12px',
                  padding: '16px',
                  background: '#fff',
                  minWidth: 0,
                }}
              >
                <h4 style={{ margin: '0 0 18px', fontSize: '14px', color: '#343434' }}>
                  Distribución por estado
                </h4>
                <div style={{ display: 'grid', gap: '16px' }}>
                  {charts.status.map((item) => {
                    const total = Math.max(indicators.total, 0)
                    const percentage = total > 0 ? Math.round((item.total / total) * 100) : 0
                    return (
                      <div key={item.status}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', marginBottom: '7px', fontSize: '12px' }}>
                          <span style={{ color: '#55514b' }}>{item.status}</span>
                          <strong style={{ color: '#343434' }}>{item.total} · {percentage}%</strong>
                        </div>
                        <div style={{ height: '9px', overflow: 'hidden', borderRadius: '99px', background: '#f0ede7' }}>
                          <div
                            style={{
                              width: `${percentage}%`,
                              height: '100%',
                              borderRadius: '99px',
                              background: item.status === 'Completada' ? '#4f9473' : item.status === 'En curso' ? '#c59a4a' : '#7188a6',
                              transition: 'width 180ms ease',
                            }}
                          />
                        </div>
                      </div>
                    )
                  })}
                </div>
              </section>

              <section
                aria-label="Distribución por prioridad"
                style={{
                  border: '1px solid #e7e2d9',
                  borderRadius: '12px',
                  padding: '16px',
                  background: '#fff',
                  minWidth: 0,
                }}
              >
                <h4 style={{ margin: '0 0 18px', fontSize: '14px', color: '#343434' }}>
                  Distribución por prioridad
                </h4>
                <div style={{ display: 'grid', gap: '16px' }}>
                  {charts.priority.map((item) => {
                    const total = Math.max(indicators.total, 0)
                    const percentage = total > 0 ? Math.round((item.total / total) * 100) : 0
                    return (
                      <div key={item.priority}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', marginBottom: '7px', fontSize: '12px' }}>
                          <span style={{ color: '#55514b' }}>{item.priority}</span>
                          <strong style={{ color: '#343434' }}>{item.total} · {percentage}%</strong>
                        </div>
                        <div style={{ height: '9px', overflow: 'hidden', borderRadius: '99px', background: '#f0ede7' }}>
                          <div
                            style={{
                              width: `${percentage}%`,
                              height: '100%',
                              borderRadius: '99px',
                              background: item.priority === 'Alta' ? '#b96b62' : item.priority === 'Media' ? '#c59a4a' : '#7188a6',
                              transition: 'width 180ms ease',
                            }}
                          />
                        </div>
                      </div>
                    )
                  })}
                </div>
              </section>

              <section
                aria-label="Evolución mensual"
                style={{
                  border: '1px solid #e7e2d9',
                  borderRadius: '12px',
                  padding: '16px',
                  background: '#fff',
                  minWidth: 0,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '14px' }}>
                  <h4 style={{ margin: 0, fontSize: '14px', color: '#343434' }}>Evolución mensual</h4>
                  <select
                    value={chartPeriod}
                    onChange={(event) => { setChartPeriod(event.target.value as typeof chartPeriod); setPage(1) }}
                    aria-label="Periodo de evolución mensual"
                    style={{
                      border: '1px solid #e7e2d9',
                      borderRadius: '8px',
                      padding: '7px 9px',
                      background: '#fff',
                      color: '#4b4842',
                      fontSize: '12px',
                    }}
                  >
                    <option value="30_days">Últimos 30 días</option>
                    <option value="6_months">Últimos 6 meses</option>
                    <option value="12_months">Últimos 12 meses</option>
                    <option value="all">Todo el histórico</option>
                  </select>
                </div>
                {(() => {
                  const maxValue = Math.max(1, ...charts.monthly.flatMap((item) => [item.created, item.completed]))
                  return (
                    <>
                      <div style={{ height: '150px', display: 'flex', alignItems: 'end', gap: 'clamp(4px, 1vw, 10px)', padding: '8px 2px 0', borderBottom: '1px solid #e7e2d9' }}>
                        {charts.monthly.map((item) => (
                          <div
                            key={item.period}
                            title={`${item.period}: ${item.created} creadas, ${item.completed} completadas`}
                            style={{ flex: '1 1 0', minWidth: 0, height: '100%', display: 'flex', alignItems: 'end', justifyContent: 'center', gap: '3px' }}
                          >
                            <div style={{ width: 'min(38%, 15px)', height: `${Math.max(item.created > 0 ? 5 : 0, (item.created / maxValue) * 100)}%`, background: '#7188a6', borderRadius: '4px 4px 0 0' }} />
                            <div style={{ width: 'min(38%, 15px)', height: `${Math.max(item.completed > 0 ? 5 : 0, (item.completed / maxValue) * 100)}%`, background: '#4f9473', borderRadius: '4px 4px 0 0' }} />
                          </div>
                        ))}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '3px', paddingTop: '7px', color: '#77736d', fontSize: '10px' }}>
                        {charts.monthly.map((item) => (
                          <span key={item.period} style={{ flex: '1 1 0', minWidth: 0, textAlign: 'center', overflow: 'hidden' }}>
                            {item.period.slice(5)}
                          </span>
                        ))}
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '14px', marginTop: '13px', color: '#66615a', fontSize: '11px' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                          <span style={{ width: '9px', height: '9px', borderRadius: '2px', background: '#7188a6' }} /> Creadas
                        </span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                          <span style={{ width: '9px', height: '9px', borderRadius: '2px', background: '#4f9473' }} /> Completadas
                        </span>
                      </div>
                    </>
                  )
                })()}
              </section>
            </div>


        {!selectedActionId &&
          !loading &&
          !errorMessage &&
          true && (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'end',
                gap: '12px',
                marginBottom: '18px',
              }}
            >
              <div
                className="controls-search"
                style={{ flex: '1 1 320px', marginBottom: 0 }}
              >
                <span aria-hidden="true">⌕</span>

                <input
                  id="improvement-actions-search-input"
                  type="search"
                  placeholder="Buscar por título o descripción..."
                  value={searchText}
                  onChange={(event) => { setSearchText(event.target.value); setPage(1) }}
                  aria-label="Buscar acciones de mejora por título o descripción"
                />
              </div>

              <label
                style={{
                  display: 'grid',
                  gap: '5px',
                  flex: '0 1 180px',
                  minWidth: '150px',
                  color: '#77736d',
                  fontSize: '12px',
                  fontWeight: 600,
                }}
              >
                Estado
                <select
                  value={statusFilter}
                  onChange={(event) => { setStatusFilter(event.target.value); setPage(1) }}
                  aria-label="Filtrar acciones por estado"
                  style={{
                    width: '100%',
                    height: '45px',
                    minHeight: '45px',
                    boxSizing: 'border-box',
                    padding: '0 12px',
                    border: '1px solid #e7e2d9',
                    borderRadius: '10px',
                    background: '#fff',
                    color: '#343434',
                    font: 'inherit',
                  }}
                >
                  <option value="Todos">Todos</option>
                  <option value="Pendiente">Pendiente</option>
                  <option value="En curso">En curso</option>
                  <option value="Completada">Completada</option>
                </select>
              </label>

              <label
                style={{
                  display: 'grid',
                  gap: '5px',
                  flex: '0 1 180px',
                  minWidth: '150px',
                  color: '#77736d',
                  fontSize: '12px',
                  fontWeight: 600,
                }}
              >
                Prioridad
                <select
                  value={priorityFilter}
                  onChange={(event) => { setPriorityFilter(event.target.value); setPage(1) }}
                  aria-label="Filtrar acciones por prioridad"
                  style={{
                    width: '100%',
                    height: '45px',
                    minHeight: '45px',
                    boxSizing: 'border-box',
                    padding: '0 12px',
                    border: '1px solid #e7e2d9',
                    borderRadius: '10px',
                    background: '#fff',
                    color: '#343434',
                    font: 'inherit',
                  }}
                >
                  <option value="Todas">Todas</option>
                  <option value="Alta">Alta</option>
                  <option value="Media">Media</option>
                  <option value="Baja">Baja</option>
                </select>
              </label>

              <label
                style={{
                  display: 'grid',
                  gap: '5px',
                  flex: '0 1 220px',
                  minWidth: '180px',
                  color: '#77736d',
                  fontSize: '12px',
                  fontWeight: 600,
                }}
              >
                Origen
                <select
                  value={originFilter}
                  onChange={(event) => { setOriginFilter(event.target.value); setPage(1) }}
                  aria-label="Filtrar acciones por origen"
                  style={{
                    width: '100%',
                    height: '45px',
                    minHeight: '45px',
                    boxSizing: 'border-box',
                    padding: '0 12px',
                    border: '1px solid #e7e2d9',
                    borderRadius: '10px',
                    background: '#fff',
                    color: '#343434',
                    font: 'inherit',
                  }}
                >
                  <option value="Todos">Todos</option>
                  {origins.map((origin) => (
                    <option key={origin} value={origin}>
                      {origin}
                    </option>
                  ))}
                </select>
              </label>

              <label
                style={{
                  display: 'grid',
                  gap: '5px',
                  flex: '0 1 220px',
                  minWidth: '180px',
                  color: '#77736d',
                  fontSize: '12px',
                  fontWeight: 600,
                }}
              >
                Control asociado
                <select
                  value={controlFilter}
                  onChange={(event) => { setControlFilter(event.target.value); setPage(1) }}
                  aria-label="Filtrar acciones por control asociado"
                  style={{
                    width: '100%',
                    height: '45px',
                    minHeight: '45px',
                    boxSizing: 'border-box',
                    padding: '0 12px',
                    border: '1px solid #e7e2d9',
                    borderRadius: '10px',
                    background: '#fff',
                    color: '#343434',
                    font: 'inherit',
                  }}
                >
                  <option value="Todos">Todos los controles</option>
                  <option value="Sin controles">Sin controles</option>
                  {allAvailableControls.map((control) => (
                    <option key={control.id} value={control.id}>
                      {control.code} — {control.name}
                    </option>
                  ))}
                </select>
              </label>

              <label
                style={{
                  display: 'grid',
                  gap: '5px',
                  flex: '0 1 170px',
                  minWidth: '150px',
                  color: '#77736d',
                  fontSize: '12px',
                  fontWeight: 600,
                }}
              >
                Vencimiento
                <select
                  value={deadlineFilter}
                  onChange={(event) => { setDeadlineFilter(event.target.value); setPage(1) }}
                  aria-label="Filtrar acciones por vencimiento"
                  style={{
                    width: '100%',
                    height: '45px',
                    minHeight: '45px',
                    boxSizing: 'border-box',
                    padding: '0 12px',
                    border: '1px solid #e7e2d9',
                    borderRadius: '10px',
                    background: '#fff',
                    color: '#343434',
                    font: 'inherit',
                  }}
                >
                  <option value="Todos">Todos</option>
                  <option value="Fuera de plazo">Fuera de plazo</option>
                  <option value="En plazo">En plazo</option>
                  <option value="Sin fecha objetivo">Sin fecha objetivo</option>
                  <option value="Completada">Completada</option>
                </select>
              </label>

              <label
                style={{
                  display: 'grid',
                  gap: '5px',
                  flex: '0 1 160px',
                  minWidth: '140px',
                  color: '#77736d',
                  fontSize: '12px',
                  fontWeight: 600,
                }}
              >
                Fecha objetivo desde
                <input
                  type="date"
                  value={targetDateFrom}
                  onChange={(event) => { setTargetDateFrom(event.target.value); setPage(1) }}
                  aria-label="Filtrar desde fecha objetivo"
                  style={{
                    width: '100%',
                    height: '45px',
                    minHeight: '45px',
                    boxSizing: 'border-box',
                    padding: '0 10px',
                    border: '1px solid #e7e2d9',
                    borderRadius: '10px',
                    background: '#fff',
                    color: '#343434',
                    font: 'inherit',
                  }}
                />
              </label>

              <label
                style={{
                  display: 'grid',
                  gap: '5px',
                  flex: '0 1 160px',
                  minWidth: '140px',
                  color: '#77736d',
                  fontSize: '12px',
                  fontWeight: 600,
                }}
              >
                Fecha objetivo hasta
                <input
                  type="date"
                  value={targetDateTo}
                  onChange={(event) => { setTargetDateTo(event.target.value); setPage(1) }}
                  min={targetDateFrom || undefined}
                  aria-label="Filtrar hasta fecha objetivo"
                  style={{
                    width: '100%',
                    height: '45px',
                    minHeight: '45px',
                    boxSizing: 'border-box',
                    padding: '0 10px',
                    border: '1px solid #e7e2d9',
                    borderRadius: '10px',
                    background: '#fff',
                    color: '#343434',
                    font: 'inherit',
                  }}
                />
              </label>
            </div>
          )}

            <div className="improvement-actions-summary">
              <strong>{pagination.total}</strong>
              <span>
                {pagination.total === 1
                  ? 'acción encontrada'
                  : 'acciones encontradas'}
                {normalizedSearchText ||
                statusFilter !== 'Todos' ||
                priorityFilter !== 'Todas' ||
                originFilter !== 'Todos' ||
                controlFilter !== 'Todos' ||
                targetDateFrom !== '' ||
                targetDateTo !== '' ||
                deadlineFilter !== 'Todos'
                  ? ` de ${pagination.total} registradas`
                  : ''}
              </span>
            </div>

            {filteredActions.length === 0 ? (
              <div className="controls-message">
                <h3>No hay resultados</h3>
                <p>
                  No hay acciones que coincidan con el texto y los filtros
                  seleccionados. Prueba a cambiar los criterios de búsqueda.
                </p>
              </div>
            ) : (
              <div className="improvement-actions-list">
                {filteredActions.map((action) => {
                const deadlineLabel = getDeadlineLabel(action)
                const statusClass = action.status
                  .toLowerCase()
                  .replace(/\s+/g, '-')
                const priorityClass = action.priority.toLowerCase()
                const deadlineClass =
                  deadlineLabel === 'Fuera de plazo'
                    ? 'overdue'
                    : deadlineLabel === 'En plazo'
                      ? 'on-time'
                      : deadlineLabel === 'Completada'
                        ? 'completed'
                        : 'no-date'

                return (
                  <article
                    className="improvement-action-card"
                    key={action.id}
                  >
                    <div className="improvement-action-card-header">
                      <div className="improvement-action-card-title">
                        <h4>{action.title}</h4>
                        <span className="improvement-action-origin">
                          {action.origin === 'Otro' && action.origin_other_detail
                            ? `Otro: ${action.origin_other_detail}`
                            : action.origin}
                        </span>
                      </div>

                      <div className="improvement-action-badges">
                        <span
                          className={`improvement-action-badge improvement-action-status-${statusClass}`}
                        >
                          {action.status}
                        </span>
                        <span
                          className={`improvement-action-badge improvement-action-priority-${priorityClass}`}
                        >
                          Prioridad {action.priority.toLowerCase()}
                        </span>
                      </div>
                    </div>

                    <p className="improvement-action-description">
                      {action.description}
                    </p>

                    <dl className="improvement-action-metadata">
                      <div>
                        <dt>Fecha objetivo</dt>
                        <dd>{formatDate(action.target_date)}</dd>
                      </div>

                      <div>
                        <dt>Vencimiento</dt>
                        <dd>
                          <span
                            className={`improvement-action-deadline improvement-action-deadline-${deadlineClass}`}
                          >
                            {deadlineLabel}
                          </span>
                        </dd>
                      </div>

                      <div>
                        <dt>Última modificación</dt>
                        <dd>
                          {new Date(action.updated_at).toLocaleDateString('es-ES')}
                        </dd>
                      </div>
                    </dl>

                    <div className="improvement-action-card-controls">
                      <span className="improvement-action-card-section-title">
                        Controles relacionados
                      </span>

                      {action.controls.length === 0 ? (
                        <p className="improvement-action-no-linked-controls">
                          Sin controles asociados
                        </p>
                      ) : (
                        <div className="improvement-action-linked-controls">
                          {action.controls.map((control) => (
                            <div
                              className="improvement-action-linked-control"
                              key={control.id}
                            >
                              <strong>{control.code}</strong>
                              <span>{control.name}</span>
                              <small>
                                Responsable: {control.responsibleName ?? 'Sin responsable'}
                              </small>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <button
                      className="improvement-action-open-detail"
                      type="button"
                      onClick={() => openActionDetail(action)}
                    >
                      Ver detalle <span aria-hidden="true">→</span>
                    </button>
                  </article>
                )
                })}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginTop: '18px' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                Acciones por página
                <select value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1) }}>
                  <option value={20}>20</option><option value={50}>50</option><option value={100}>100</option>
                </select>
              </label>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span>Página {pagination.page} de {Math.max(pagination.total_pages, 1)}</span>
                <button className="secondary-button" type="button" disabled={!pagination.has_previous || loading} onClick={() => setPage((current) => Math.max(1, current - 1))}>Anterior</button>
                <button className="secondary-button" type="button" disabled={!pagination.has_next || loading} onClick={() => setPage((current) => current + 1)}>Siguiente</button>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  )
}

export default ImprovementActionsPage
