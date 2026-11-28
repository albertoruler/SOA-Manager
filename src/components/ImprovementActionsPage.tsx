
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

interface ActionControlLink {
  action_id: string
  organization_control_id: string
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

interface User {
  id: string
  display_name: string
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

function getDeadlineLabel(action: ImprovementAction) {
  if (action.status === 'Completada') return 'Completada'
  if (!action.target_date) return 'Sin fecha objetivo'

  const today = new Date()
  const todayLocal = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  )

  const [year, month, day] = action.target_date.split('-').map(Number)
  const targetDate = new Date(year, month - 1, day)

  return targetDate < todayLocal ? 'Fuera de plazo' : 'En plazo'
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

  const loadActions = useCallback(async () => {
    try {
      setErrorMessage(null)

      const { data: actionData, error: actionError } = await supabase
        .from('improvement_actions')
        .select(`
          id,
          organization_id,
          title,
          description,
          origin,
          origin_other_detail,
          priority,
          status,
          created_at,
          target_date,
          completed_at,
          notes,
          updated_at,
          version
        `)
        .eq('organization_id', organizationId)
        .order('updated_at', { ascending: false })

      if (actionError) throw actionError

      const organizationActions = (actionData ?? []) as ImprovementAction[]

      const {
        data: organizationControlData,
        error: organizationControlError,
      } = await supabase
        .from('organization_controls')
        .select('id, control_id, responsible_user_id')
        .eq('organization_id', organizationId)

      if (organizationControlError) throw organizationControlError

      const organizationControlList =
        (organizationControlData ?? []) as OrganizationControl[]

      setOrganizationControls(organizationControlList)

      const controlIds = [
        ...new Set(
          organizationControlList.map((control) => control.control_id),
        ),
      ]

      let catalogControlList: Control[] = []

      if (controlIds.length > 0) {
        const { data: controlData, error: controlError } =
          await supabase
            .from('controls')
            .select('id, code, name')
            .in('id', controlIds)

        if (controlError) throw controlError
        catalogControlList = (controlData ?? []) as Control[]
      }

      setCatalogControls(catalogControlList)

      if (organizationActions.length === 0) {
        setActions([])
        return
      }

      const { data: linkData, error: linkError } = await supabase
        .from('improvement_action_controls')
        .select('action_id, organization_control_id')
        .eq('organization_id', organizationId)

      if (linkError) throw linkError

      const links = (linkData ?? []) as ActionControlLink[]

      const responsibleUserIds = [
        ...new Set(
          organizationControlList
            .map((control) => control.responsible_user_id)
            .filter((id): id is string => id !== null),
        ),
      ]

      let users: User[] = []

      if (responsibleUserIds.length > 0) {
        const { data: userData, error: userError } =
          await supabase
            .from('users')
            .select('id, display_name')
            .in('id', responsibleUserIds)

        if (userError) throw userError
        users = (userData ?? []) as User[]
      }

      const controlsById = new Map(
        catalogControlList.map((control) => [control.id, control]),
      )

      const usersById = new Map(
        users.map((user) => [user.id, user.display_name]),
      )

      const organizationControlsById = new Map(
        organizationControlList.map((control) => [control.id, control]),
      )

      const enrichedActions: EnrichedAction[] = organizationActions.map(
        (action) => {
          const actionLinks = links.filter(
            (link) => link.action_id === action.id,
          )

          const associatedControls = actionLinks
            .map((link): ActionControlDetails | null => {
              const organizationControl =
                organizationControlsById.get(link.organization_control_id)

              if (!organizationControl) return null

              const catalogControl = controlsById.get(
                organizationControl.control_id,
              )

              if (!catalogControl) return null

              const responsibleName =
                organizationControl.responsible_user_id
                  ? usersById.get(organizationControl.responsible_user_id) ?? null
                  : null

              return {
                id: organizationControl.id,
                code: catalogControl.code,
                name: catalogControl.name,
                responsibleName,
                responsibleUserId: organizationControl.responsible_user_id,
              }
            })
            .filter(
              (control): control is ActionControlDetails => control !== null,
            )

          return { ...action, controls: associatedControls }
        },
      )

      setActions(enrichedActions)
    } catch (error) {
      console.error('Error al cargar las acciones de mejora:', error)
      setActions([])
      setErrorMessage(
        'No se han podido cargar las acciones de mejora. Comprueba tu conexión e inténtalo de nuevo.',
      )
    } finally {
      setLoading(false)
    }
  }, [organizationId])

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

  const selectableControls = canManageOrganization
    ? organizationControls
    : organizationControls.filter(
        (control) => control.responsible_user_id === userId,
      )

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

  const availableControls = selectableControls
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

    if (!canManageOrganization && selectedControlIds.length === 0) {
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
                    (!canManageOrganization && selectedControlIds.length === 0)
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
        ) : selectedActionId ? null : actions.length === 0 ? (
          <div className="controls-message">
            <div className="empty-icon">↗</div>
            <h3>No hay acciones de mejora</h3>
            <p>
              Todavía no existen acciones registradas en esta organización.
            </p>
          </div>
        ) : (
          <>
            <div className="improvement-actions-summary">
              <strong>{actions.length}</strong>
              <span>
                {actions.length === 1
                  ? 'acción registrada'
                  : 'acciones registradas'}
              </span>
            </div>

            <div className="improvement-actions-list">
              {actions.map((action) => {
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
          </>
        )}
      </section>
    </div>
  )
}

export default ImprovementActionsPage
