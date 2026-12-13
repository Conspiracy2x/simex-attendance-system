export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "17.1"
  }
  public: {
    Tables: {
      account_access: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          modules: string[]
          permissions: NonNullable<Json>
          site_ids: string[]
          status: Database["public"]["Enums"]["account_status"]
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          modules?: string[]
          permissions?: NonNullable<Json>
          site_ids?: string[]
          status?: Database["public"]["Enums"]["account_status"]
          updated_at?: string
          user_id: string
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          modules?: string[]
          permissions?: NonNullable<Json>
          site_ids?: string[]
          status?: Database["public"]["Enums"]["account_status"]
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      attendance_batches: {
        Row: {
          accuracy_m: number | null
          client_ref: string
          distance_m: number | null
          event: string
          exception_reason: string | null
          exception_reviewed_at: string | null
          exception_reviewed_by: string | null
          exception_status: string | null
          gps_verified: boolean
          id: string
          latitude: number
          longitude: number
          mode: string
          site_id: string
          submitted_at: string
          submitted_by: string
          team_id: string | null
          work_date: string
        }
        ComputedFields: never
        Insert: {
          accuracy_m?: number | null
          client_ref: string
          distance_m?: number | null
          event: string
          exception_reason?: string | null
          exception_reviewed_at?: string | null
          exception_reviewed_by?: string | null
          exception_status?: string | null
          gps_verified: boolean
          id?: string
          latitude: number
          longitude: number
          mode: string
          site_id: string
          submitted_at?: string
          submitted_by: string
          team_id?: string | null
          work_date: string
        }
        Update: {
          accuracy_m?: number | null
          client_ref?: string
          distance_m?: number | null
          event?: string
          exception_reason?: string | null
          exception_reviewed_at?: string | null
          exception_reviewed_by?: string | null
          exception_status?: string | null
          gps_verified?: boolean
          id?: string
          latitude?: number
          longitude?: number
          mode?: string
          site_id?: string
          submitted_at?: string
          submitted_by?: string
          team_id?: string | null
          work_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "attendance_batches_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "sites"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "attendance_batches_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["id"]
          },
        ]
      }
      attendance_corrections: {
        Row: {
          employee_id: string
          event: string
          id: string
          original_time: string | null
          proposed_time: string | null
          reason: string
          remove: boolean
          requested_at: string
          requested_by: string
          review_note: string
          reviewed_at: string | null
          reviewed_by: string | null
          site_id: string
          status: string
          work_date: string
        }
        ComputedFields: never
        Insert: {
          employee_id: string
          event: string
          id?: string
          original_time?: string | null
          proposed_time?: string | null
          reason: string
          remove?: boolean
          requested_at?: string
          requested_by: string
          review_note?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          site_id: string
          status?: string
          work_date: string
        }
        Update: {
          employee_id?: string
          event?: string
          id?: string
          original_time?: string | null
          proposed_time?: string | null
          reason?: string
          remove?: boolean
          requested_at?: string
          requested_by?: string
          review_note?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          site_id?: string
          status?: string
          work_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "attendance_corrections_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "attendance_corrections_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "sites"
            referencedColumns: ["id"]
          },
        ]
      }
      attendance_photos: {
        Row: {
          batch_id: string
          bytes: number | null
          created_at: string
          deleted_at: string | null
          deletion_reason: string | null
          id: string
          retention_hold: boolean
          site_id: string
          storage_path: string
        }
        ComputedFields: never
        Insert: {
          batch_id: string
          bytes?: number | null
          created_at?: string
          deleted_at?: string | null
          deletion_reason?: string | null
          id?: string
          retention_hold?: boolean
          site_id: string
          storage_path: string
        }
        Update: {
          batch_id?: string
          bytes?: number | null
          created_at?: string
          deleted_at?: string | null
          deletion_reason?: string | null
          id?: string
          retention_hold?: boolean
          site_id?: string
          storage_path?: string
        }
        Relationships: [
          {
            foreignKeyName: "attendance_photos_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "attendance_batches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "attendance_photos_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "sites"
            referencedColumns: ["id"]
          },
        ]
      }
      attendance_records: {
        Row: {
          batch_id: string
          employee_id: string
          event: string
          id: string
          recorded_at: string
          recorded_by: string
          site_id: string
          status: string
          work_date: string
        }
        ComputedFields: never
        Insert: {
          batch_id: string
          employee_id: string
          event: string
          id?: string
          recorded_at?: string
          recorded_by: string
          site_id: string
          status?: string
          work_date: string
        }
        Update: {
          batch_id?: string
          employee_id?: string
          event?: string
          id?: string
          recorded_at?: string
          recorded_by?: string
          site_id?: string
          status?: string
          work_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "attendance_records_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "attendance_batches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "attendance_records_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "attendance_records_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "sites"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_logs: {
        Row: {
          action: string
          actor_id: string | null
          created_at: string
          details: NonNullable<Json>
          id: string
          subject_id: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id?: string | null
          created_at?: string
          details?: NonNullable<Json>
          id?: string
          subject_id?: string | null
        }
        Update: {
          action?: string
          actor_id?: string | null
          created_at?: string
          details?: NonNullable<Json>
          id?: string
          subject_id?: string | null
        }
        Relationships: []
      }
      employee_transfers: {
        Row: {
          employee_id: string
          from_site_id: string | null
          from_team_id: string | null
          id: string
          moved_at: string
          moved_by: string | null
          to_site_id: string | null
          to_team_id: string | null
        }
        ComputedFields: never
        Insert: {
          employee_id: string
          from_site_id?: string | null
          from_team_id?: string | null
          id?: string
          moved_at?: string
          moved_by?: string | null
          to_site_id?: string | null
          to_team_id?: string | null
        }
        Update: {
          employee_id?: string
          from_site_id?: string | null
          from_team_id?: string | null
          id?: string
          moved_at?: string
          moved_by?: string | null
          to_site_id?: string | null
          to_team_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "employee_transfers_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
        ]
      }
      employees: {
        Row: {
          created_at: string
          created_by: string | null
          department: string
          designation: string
          employee_code: string
          employment_type: string
          full_name: string
          id: string
          joining_date: string | null
          mobile_number: string
          profile_details: Json
          qr_token: string
          site_id: string
          staff_type: string | null
          status: string
          team_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          department?: string
          designation?: string
          employee_code: string
          employment_type?: string
          full_name: string
          id?: string
          joining_date?: string | null
          mobile_number?: string
          profile_details?: Json
          qr_token?: string
          site_id: string
          staff_type?: string | null
          status?: string
          team_id?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          department?: string
          designation?: string
          employee_code?: string
          employment_type?: string
          full_name?: string
          id?: string
          joining_date?: string | null
          mobile_number?: string
          profile_details?: Json
          qr_token?: string
          site_id?: string
          staff_type?: string | null
          status?: string
          team_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "employees_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "sites"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employees_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["id"]
          },
        ]
      }
      holidays: {
        Row: {
          created_at: string
          created_by: string | null
          day: string
          id: string
          kind: string
          name: string
          site_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          day: string
          id?: string
          kind?: string
          name: string
          site_id?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          day?: string
          id?: string
          kind?: string
          name?: string
          site_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "holidays_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "sites"
            referencedColumns: ["id"]
          },
        ]
      }
      invitations: {
        Row: {
          created_at: string
          created_by: string
          expires_at: string
          id: string
          recipient_email: string
          revoked_at: string | null
          token_hash: string
          used_at: string | null
          used_by: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by: string
          expires_at: string
          id?: string
          recipient_email: string
          revoked_at?: string | null
          token_hash: string
          used_at?: string | null
          used_by?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string
          expires_at?: string
          id?: string
          recipient_email?: string
          revoked_at?: string | null
          token_hash?: string
          used_at?: string | null
          used_by?: string | null
        }
        Relationships: []
      }
      leave_requests: {
        Row: {
          employee_id: string
          end_date: string
          half_day: boolean
          id: string
          leave_type: string
          reason: string
          requested_at: string
          requested_by: string
          reviewed_at: string | null
          reviewed_by: string | null
          site_id: string
          start_date: string
          status: string
        }
        ComputedFields: never
        Insert: {
          employee_id: string
          end_date: string
          half_day?: boolean
          id?: string
          leave_type: string
          reason?: string
          requested_at?: string
          requested_by: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          site_id: string
          start_date: string
          status?: string
        }
        Update: {
          employee_id?: string
          end_date?: string
          half_day?: boolean
          id?: string
          leave_type?: string
          reason?: string
          requested_at?: string
          requested_by?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          site_id?: string
          start_date?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "leave_requests_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "leave_requests_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "sites"
            referencedColumns: ["id"]
          },
        ]
      }
      login_activity: {
        Row: {
          created_at: string
          id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          user_id?: string
        }
        Relationships: []
      }
      overtime_approvals: {
        Row: {
          decided_at: string
          decided_by: string
          employee_id: string
          id: string
          minutes: number
          site_id: string
          status: string
          work_date: string
        }
        ComputedFields: never
        Insert: {
          decided_at?: string
          decided_by: string
          employee_id: string
          id?: string
          minutes: number
          site_id: string
          status: string
          work_date: string
        }
        Update: {
          decided_at?: string
          decided_by?: string
          employee_id?: string
          id?: string
          minutes?: number
          site_id?: string
          status?: string
          work_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "overtime_approvals_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "overtime_approvals_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "sites"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          created_at: string
          email: string
          full_name: string
          id: string
          mobile_number: string
          preferences: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          email: string
          full_name?: string
          id: string
          mobile_number?: string
          preferences?: NonNullable<Json>
        }
        Update: {
          created_at?: string
          email?: string
          full_name?: string
          id?: string
          mobile_number?: string
          preferences?: NonNullable<Json>
        }
        Relationships: []
      }
      site_policy_versions: {
        Row: {
          created_at: string
          created_by: string | null
          effective_from: string
          id: string
          policy: NonNullable<Json>
          site_id: string
          working_days: number[]
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          effective_from: string
          id?: string
          policy: NonNullable<Json>
          site_id: string
          working_days: number[]
        }
        Update: {
          created_at?: string
          created_by?: string | null
          effective_from?: string
          id?: string
          policy?: NonNullable<Json>
          site_id?: string
          working_days?: number[]
        }
        Relationships: [
          {
            foreignKeyName: "site_policy_versions_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "sites"
            referencedColumns: ["id"]
          },
        ]
      }
      sites: {
        Row: {
          address: string
          boundary_type: string
          code: string
          created_at: string
          created_by: string | null
          id: string
          latitude: number | null
          longitude: number | null
          max_gps_accuracy_m: number
          name: string
          policy: NonNullable<Json>
          polygon: NonNullable<Json>
          radius_m: number
          status: string
          updated_at: string
          working_days: number[]
        }
        ComputedFields: never
        Insert: {
          address?: string
          boundary_type?: string
          code: string
          created_at?: string
          created_by?: string | null
          id?: string
          latitude?: number | null
          longitude?: number | null
          max_gps_accuracy_m?: number
          name: string
          policy?: NonNullable<Json>
          polygon?: NonNullable<Json>
          radius_m?: number
          status?: string
          updated_at?: string
          working_days?: number[]
        }
        Update: {
          address?: string
          boundary_type?: string
          code?: string
          created_at?: string
          created_by?: string | null
          id?: string
          latitude?: number | null
          longitude?: number | null
          max_gps_accuracy_m?: number
          name?: string
          policy?: NonNullable<Json>
          polygon?: NonNullable<Json>
          radius_m?: number
          status?: string
          updated_at?: string
          working_days?: number[]
        }
        Relationships: []
      }
      system_bootstrap: {
        Row: {
          claimed_at: string | null
          claimed_user_id: string | null
          developer_email: string
          singleton: boolean
        }
        ComputedFields: never
        Insert: {
          claimed_at?: string | null
          claimed_user_id?: string | null
          developer_email: string
          singleton?: boolean
        }
        Update: {
          claimed_at?: string | null
          claimed_user_id?: string | null
          developer_email?: string
          singleton?: boolean
        }
        Relationships: []
      }
      teams: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          kind: string
          manager_user_id: string | null
          name: string
          site_id: string
          status: string
          supervisor_employee_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          kind?: string
          manager_user_id?: string | null
          name: string
          site_id: string
          status?: string
          supervisor_employee_id?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          kind?: string
          manager_user_id?: string | null
          name?: string
          site_id?: string
          status?: string
          supervisor_employee_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "teams_site_id_fkey"
            columns: ["site_id"]
            isOneToOne: false
            referencedRelation: "sites"
            referencedColumns: ["id"]
          },
        ]
      }
      user_roles: {
        Row: {
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      employee_payment_request: {
        Args: { p_site: string; p_action: string; p_subject?: string; p_payload?: Json }
        Returns: Json
      }
      import_employees_with_payment: {
        Args: { p_site: string; p_rows: Json }
        Returns: Json
      }
      attendance_days: {
        Args: {
          _employee_id?: string
          _from: string
          _site_id?: string
          _to: string
        }
        Returns: Json
      }
      can_access_site: { Args: { _site: string }; Returns: boolean }
      can_manage_construction_sites: { Args: Record<PropertyKey, never>; Returns: boolean }
      manage_work_location_permissions: {
        Args: { p_site: string; p_user: string; p_payroll?: string[]; p_payment?: boolean }
        Returns: Json
      }
      create_invitation: {
        Args: { _days?: number; _email: string }
        Returns: string
      }
      delete_site: { Args: { _site_id: string }; Returns: undefined }
      geo_distance_m: {
        Args: { lat1: number; lat2: number; lng1: number; lng2: number }
        Returns: number
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      is_site_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_staff: { Args: Record<PropertyKey, never>; Returns: boolean }
      manage_account: {
        Args: {
          _modules: string[]
          _permissions?: Json
          _role: Database["public"]["Enums"]["app_role"]
          _site_ids?: string[]
          _status: Database["public"]["Enums"]["account_status"]
          _user_id: string
        }
        Returns: undefined
      }
      photo_site_allowed: { Args: { _name: string }; Returns: boolean }
      point_in_polygon: {
        Args: { _lat: number; _lng: number; _poly: Json }
        Returns: boolean
      }
      record_login: { Args: Record<PropertyKey, never>; Returns: undefined }
      review_exception: {
        Args: { _approve: boolean; _batch_id: string }
        Returns: undefined
      }
      revoke_invitation: { Args: { _id: string }; Returns: undefined }
      set_site_managers: {
        Args: { _site_id: string; _user_ids: string[] }
        Returns: undefined
      }
      staff_directory: {
        Args: Record<PropertyKey, never>
        Returns: {
          full_name: string
          role: Database["public"]["Enums"]["app_role"]
          site_ids: string[]
          user_id: string
        }[]
      }
      submit_attendance: {
        Args: {
          _accuracy: number
          _client_ref: string
          _employee_ids: string[]
          _event: string
          _gps_age_s: number
          _lat: number
          _lng: number
          _mode: string
          _photo_paths: string[]
          _site_id: string
          _team_id: string
        }
        Returns: Json
      }
      validate_registration: {
        Args: { _code: string; _email: string }
        Returns: boolean
      }
    }
    Enums: {
      account_status:
        | "pending_verification"
        | "pending_approval"
        | "active"
        | "rejected"
        | "suspended"
        | "deactivated"
      app_role: "developer" | "admin" | "manager"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      account_status: [
        "pending_verification",
        "pending_approval",
        "active",
        "rejected",
        "suspended",
        "deactivated",
      ],
      app_role: ["developer", "admin", "manager"],
    },
  },
} as const
